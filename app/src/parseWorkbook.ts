// Reads the Reefer spot plan workbook (.xlsm) saved by Excel, or its EXPORT TO PHONE file (.xlsx, values only).
// The .xlsm gives the cached formula values, so it must be saved in Excel after the last change.
import * as XLSX from 'xlsx';
import { nowIso, parsePos, plugBayOf, type Plan, type Reefer } from './model';

type Row = unknown[];

function rowsOf(wb: XLSX.WorkBook, name: string): Row[] {
  const ws = wb.Sheets[name];
  if (!ws) return [];
  return XLSX.utils.sheet_to_json<Row>(ws, { header: 1, defval: '', blankrows: false, raw: true });
}

function str(v: unknown): string {
  return v === null || v === undefined ? '' : String(v).trim();
}

function num(v: unknown): number | null {
  if (v === '' || v === null || v === undefined) return null;
  const n = typeof v === 'number' ? v : Number(String(v).replace(',', '.'));
  return Number.isFinite(n) ? n : null;
}

function contNo(v: unknown): string {
  return str(v).replace(/\s+/g, '').toUpperCase();
}

export class WorkbookError extends Error {}

/**
 * Excel time text "yyyy-mm-dd hh:mm[:ss]" -> ISO. With a zone marker at the end ("Z", "UTC", "GMT", "+08:00", "-0330",
 * "UTC+8") it is read in that zone (EXPORT TO PHONE from workbook v32 writes UTC). Without one (older files) it is
 * read as the phone's local time, as before (that assumed the phone was in the same zone as the PC).
 */
export function excelTimeToIso(v: unknown): string | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})(?::(\d{2}))?(?:\.\d+)?\s*(Z|UTC|GMT)?\s*(?:([+-])(\d{1,2})(?::?(\d{2}))?)?\s*$/i.exec(str(v));
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = [+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +(m[6] ?? 0)];
  let t: number;
  if (m[7] || m[8]) {
    const off = m[8] ? (m[8] === '-' ? -1 : 1) * (+m[9] * 60 + +(m[10] ?? 0)) : 0;
    t = Date.UTC(y, mo, d, h, mi, s) - off * 60_000;
  } else {
    t = new Date(y, mo, d, h, mi, s).getTime();
  }
  return isNaN(t) ? undefined : new Date(t).toISOString();
}

/** Excel date serial -> ISO, read as local time (utc = false) or as UTC. */
function excelSerialToIso(serial: number, utc = false): string | undefined {
  if (!(serial > 0)) return undefined;
  const p = XLSX.SSF.parse_date_code(serial);
  if (!p) return undefined;
  const a = [p.y, p.m - 1, p.d, p.H, p.M, Math.floor(p.S)] as const;
  return (utc ? new Date(Date.UTC(...a)) : new Date(...a)).toISOString();
}

interface Lists {
  special: Map<string, string>;
  attention: Map<string, string>;
  posNotes: Map<string, string>;
}

/** Reefers of one plan sheet (LOADING = final plan, DISCHARGE = arrival plan, same columns). */
function planReefers(rows: Row[], sheet: string, lists: Lists): Reefer[] {
  if (!rows.length) return [];
  const header = rows[0].map(h => str(h).toUpperCase());
  const col = (name: string) => header.indexOf(name);
  const C = {
    pos: col('POSITION'), id: col('ID'), number: col('NUMBER'), pol: col('POL'), pod: col('POD'),
    temp: col('TEMP'), vent: col('VENT'), hum: col('HUM'), o2: col('O2'), co2: col('CO2'),
    plugBay: col('PLUG BAY'), deck: col('DECK/HOLD'), full: col('FULL NO'), restow: col('RESTOW'),
    manTemp: col('MAN TEMP'), tempDiff: col('TEMP DIFF'),
  };
  if (C.pos < 0 || C.pol < 0 || C.pod < 0) throw new WorkbookError(`${sheet} header not recognised (POSITION / POL / POD missing).`);

  const reefers: Reefer[] = [];
  const seen = new Set<string>();
  for (const r of rows.slice(1)) {
    const rawPos = str(r[C.pos]);
    if (!/^\d{5,7}$/.test(rawPos)) continue;
    const pos = rawPos.padStart(6, '0').slice(-6);
    const cont = C.full >= 0 && contNo(r[C.full]) ? contNo(r[C.full]) : contNo(str(r[C.id]) + str(r[C.number]));
    if (!cont || seen.has(cont)) continue;
    seen.add(cont);
    const { bay, row, tier } = parsePos(pos);
    const plug = num(r[C.plugBay]);
    reefers.push({
      cont, pos, bay, row, tier,
      plugBay: plug ?? plugBayOf(bay),
      deck: C.deck >= 0 ? str(r[C.deck]).toUpperCase() === 'DECK' : tier >= 80,
      pol: str(r[C.pol]), pod: str(r[C.pod]),
      temp: num(r[C.temp]),
      manTemp: C.manTemp >= 0 ? num(r[C.manTemp]) : null,
      tempDiff: C.tempDiff >= 0 && str(r[C.tempDiff]).toUpperCase() === 'DIFF',
      vent: num(r[C.vent]), hum: num(r[C.hum]), o2: num(r[C.o2]), co2: num(r[C.co2]),
      special: lists.special.get(cont) ?? '',
      attention: lists.attention.has(cont) ? lists.attention.get(cont)! : null,
      posNote: lists.posNotes.get(pos) ?? '',
      restow: C.restow >= 0 ? str(r[C.restow]) : '',
    });
  }
  return reefers;
}

/**
 * LOADING = final plan (what stays on board and what is loaded). DISCHARGE (workbook v24+) = arrival plan:
 * its reefers that are not in LOADING are added as "carried" (to discharge; DISCH mode, at their arrival slot).
 */
export async function parseWorkbook(file: File): Promise<Plan> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, {
    type: 'array',
    sheets: ['LOADING', 'DISCHARGE', 'Special', 'ATTENTION', 'Notes', 'Home', 'PortGroups', 'positions', 'EXPORT'],
  });
  if (!wb.Sheets['LOADING']) throw new WorkbookError('Sheet LOADING not found. Is this the reefer spot plan file?');

  // Lists by container number
  const special = new Map<string, string>();
  for (const r of rowsOf(wb, 'Special').slice(1)) {
    const c = contNo(r[0]);
    if (c.length >= 10) special.set(c, str(r[1]).toUpperCase() || 'PHARMA');
  }
  const attention = new Map<string, string>();
  for (const r of rowsOf(wb, 'ATTENTION').slice(1)) {
    const c = contNo(r[0]);
    if (c.length >= 10) attention.set(c, str(r[1]));
  }
  const posNotes = new Map<string, string>();
  for (const r of rowsOf(wb, 'Notes').slice(1)) {
    const p = str(r[0]);
    if (/^\d{5,6}$/.test(p)) posNotes.set(p.padStart(6, '0'), str(r[1]));
  }
  const lists = { special, attention, posNotes };

  let currentPort = '';
  for (const r of rowsOf(wb, 'Home')) {
    const i = r.findIndex(v => str(v).toUpperCase() === 'CURRENT PORT');
    if (i >= 0) { currentPort = str(r[i + 1]); break; }
  }

  // EXPORT TO PHONE info; the full workbook keeps the CLOSE PORT time in the hidden name PhoneCutoff
  let exportedAt: string | undefined;
  let exportedZoned = false;
  let cutoff: string | undefined;
  let portNo: number | undefined;
  for (const r of rowsOf(wb, 'EXPORT')) {
    const k = str(r[0]).toUpperCase();
    if (k === 'EXPORTED') {
      exportedAt = excelTimeToIso(r[1]);
      exportedZoned = /\d:\d{2}(:\d{2})?(\.\d+)?\s*(Z|UTC|GMT|[+-]\d)/i.test(str(r[1]));
    }
    if (k === 'PHONE CUTOFF') cutoff = excelTimeToIso(r[1]);
    if (k === 'PORT NO') { const n = Number(str(r[1])); if (Number.isInteger(n) && n > 0) portNo = n; }
  }
  if (!cutoff) {
    // PhoneCutoffUTC (planned for workbook v32) is in UTC; PhoneCutoff is in the PC's local time
    const name = (n: string) => wb.Workbook?.Names?.find(x => x.Name === n);
    const serial = (n: { Ref: string }) => Number(String(n.Ref).replace(/^=/, ''));
    const u = name('PhoneCutoffUTC'), l = name('PhoneCutoff');
    cutoff = u ? excelSerialToIso(serial(u), true) : l ? excelSerialToIso(serial(l)) : undefined;
  }

  const ports: string[] = [];
  const pg = rowsOf(wb, 'PortGroups');
  const pgHead = pg.findIndex(r => r.some(v => str(v).toUpperCase().startsWith('ROTATION')));
  if (pgHead >= 0) {
    const ci = pg[pgHead].findIndex(v => str(v).toUpperCase().startsWith('ROTATION'));
    for (const r of pg.slice(pgHead + 1)) {
      const p = str(r[ci]);
      if (p && !ports.includes(p)) ports.push(p);
    }
  }

  // 5-letter port codes of the EDI (CODE) -> the workbook's own port names (PORT), from the PortGroups table
  const portMap: Record<string, string> = {};
  const cHead = pg.findIndex(r => r.some(v => str(v).toUpperCase() === 'CODE') && r.some(v => str(v).toUpperCase() === 'PORT'));
  if (cHead >= 0) {
    const ci = pg[cHead].findIndex(v => str(v).toUpperCase() === 'CODE');
    const pi = pg[cHead].findIndex(v => str(v).toUpperCase() === 'PORT');
    for (const r of pg.slice(cHead + 1)) {
      const code = str(r[ci]).toUpperCase(), port = str(r[pi]);
      if (/^[A-Z0-9]{5}$/.test(code) && port) portMap[code] = port;
    }
  }

  const final = planReefers(rowsOf(wb, 'LOADING'), 'LOADING', lists);
  const arrival = wb.Sheets['DISCHARGE'] ? planReefers(rowsOf(wb, 'DISCHARGE'), 'DISCHARGE', lists) : [];
  const hasArrival = arrival.length > 0;
  let reefers: Reefer[];
  if (!final.length) {
    reefers = arrival; // only the arrival plan imported so far: it is the plan
  } else {
    const byCont = new Map(final.map(r => [r.cont, r]));
    const carried: Reefer[] = [];
    for (const a of arrival) {
      const f = byCont.get(a.cont);
      if (!f) { carried.push({ ...a, carried: true, restow: '' }); continue; }
      // same container (by number) in both plans: lifted and loaded back in this port when its slot changed,
      // or when the planner gave it this port as the new POL (it can even stay in the same slot)
      if (f.pos !== a.pos) f.arrPos = a.pos;
      if (currentPort && f.pol === currentPort && a.pol !== currentPort) f.arrPol = a.pol;
    }
    reefers = [...final, ...carried];
  }
  if (!reefers.length) {
    throw new WorkbookError('No reefers found on LOADING / DISCHARGE. Import the BAP in Excel, let it recalculate, save the file (or EXPORT TO PHONE) and try again.');
  }

  // ports seen in the plan but missing from the voyage list go to the end
  for (const r of reefers) for (const p of [r.pol, r.pod]) if (p && !ports.includes(p)) ports.push(p);

  const slots: string[] = [];
  for (const r of rowsOf(wb, 'positions').slice(1)) {
    const p = str(r[0]);
    if (/^\d{5,6}$/.test(p)) slots.push(p.padStart(6, '0'));
  }

  const importedAt = nowIso();
  return {
    id: `${file.name}@${importedAt}`, fileName: file.name, importedAt, currentPort, ports, reefers, slots,
    hasArrival, exportedAt, exportedZoned: exportedAt ? exportedZoned : undefined, cutoff, portNo,
    portMap: Object.keys(portMap).length ? portMap : undefined,
    sources: [{ kind: 'xlsm', name: file.name, at: importedAt, date: exportedAt }],
  };
}
