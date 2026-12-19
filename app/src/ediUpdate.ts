// A BAPLIE (EDI) opened on top of the workbook plan: works out the new plan and what changed. Saves nothing.
// The EDI gives position, POL, POD and the set point; the workbook keeps the manifest data (temp, vent, specials, notes).
import type { EdiFile } from './parseEdi';
import { nowIso, parsePos, plugBayOf, type Plan, type PlanSource, type Reefer } from './model';

export interface EdiUpdate {
  edi: { fileName: string; port: string; code: string; date: string; voyage: string; version: string; nextPort: string };
  /** final = plan of the current port (departure); arrival = plan of the previous port (what came on board) */
  stage: 'final' | 'arrival';
  plan: Plan;
  total: number;
  added: { cont: string; pos: string }[];
  removed: { cont: string; pos: string; note?: string }[];
  moved: { cont: string; from: string; to: string }[];
  tempDiff: number;
  /** the reefers behind tempDiff: set point of the EDI vs the manifest */
  tempDiffs: { cont: string; pos: string; bay: number; set: number | null; man: number | null }[];
  noManifest: number;
  podChanged: number;
  carried: number;
  /** set when the EDI cannot update the open plan: it can only be viewed (the reason) */
  viewOnly?: string;
}

const same = (a?: string, b?: string) => (a ?? '').trim().toUpperCase() === (b ?? '').trim().toUpperCase();

/** "Sources" of a plan: the workbook (older plans have no list) and the EDI updates after it. */
export function sourcesOf(p: Plan): PlanSource[] {
  return p.sources ?? [{ kind: 'xlsm', name: p.fileName, at: p.importedAt, date: p.exportedAt }];
}

/** The EDI alone as a plan to look at: no comparison with the workbook, nothing to apply. */
function viewOnlyUpdate(old: Plan | null, edi: EdiFile, reason: string): EdiUpdate {
  const portName = (code: string) => (code ? old?.portMap?.[code.toUpperCase()] ?? code.slice(2) : '');
  const reefers: Reefer[] = [];
  for (const b of edi.boxes) {
    if (b.tmp === null) continue;
    const { bay, row, tier } = parsePos(b.pos);
    reefers.push({
      cont: b.cont, pos: b.pos, bay, row, tier, plugBay: plugBayOf(bay), deck: tier >= 80,
      pol: portName(b.pol), pod: portName(b.pod), temp: b.tmp, manTemp: null, tempDiff: false,
      vent: null, hum: null, o2: null, co2: null, special: '', attention: null, posNote: '', restow: '',
      dg: b.dgs.length ? b.dgs.map(d => ({ ...d })) : undefined,
    });
  }
  const name = portName(edi.port);
  const ports = [...(old?.ports ?? [])];
  for (const r of reefers) for (const p of [r.pol, r.pod]) if (p && !ports.some(x => same(x, p))) ports.push(p);
  const at = nowIso();
  const plan: Plan = {
    id: `${edi.fileName}@${at}`, fileName: edi.fileName, importedAt: at, currentPort: name, ports, reefers,
    slots: old?.slots ?? [], portMap: old?.portMap,
    sources: [{ kind: 'edi', name: edi.fileName, at, date: edi.date, port: edi.port.toUpperCase() }],
  };
  return {
    edi: { fileName: edi.fileName, port: name, code: edi.port, date: edi.date, voyage: edi.voyage, version: edi.version, nextPort: portName(edi.nextPort) },
    stage: 'final', plan, total: reefers.length, added: [], removed: [], moved: [],
    tempDiff: 0, tempDiffs: [], noManifest: 0, podChanged: 0, carried: 0, viewOnly: reason,
  };
}

/** The update of the open plan, or a view-only plan when this EDI cannot update it (other port, older, conflicts). */
export function prepareEdiUpdate(old: Plan | null, edi: EdiFile): EdiUpdate {
  try {
    return makeUpdate(old, edi);
  } catch (e) {
    if (e instanceof ViewOnly) return viewOnlyUpdate(old, edi, e.message);
    throw e;
  }
}

class ViewOnly extends Error {}

function makeUpdate(old: Plan | null, edi: EdiFile): EdiUpdate {
  if (!old) throw new ViewOnly('No plan is open. Open the workbook (.xlsm) first: the EDI only updates the plan made from it.');
  const portName = (code: string) => (code ? old.portMap?.[code.toUpperCase()] ?? code.slice(2) : '');
  const cur = old.currentPort;
  const name = portName(edi.port);
  const idx = old.ports.findIndex(p => same(p, cur));
  const prev = idx > 0 ? old.ports[idx - 1] : '';
  const sources = sourcesOf(old);
  const ediSources = sources.filter(s => s.kind === 'edi');

  let stage: EdiUpdate['stage'];
  if (same(name, cur)) stage = 'final';
  else if (prev && same(name, prev)) {
    stage = 'arrival';
    if (old.reefers.some(r => !r.carried && same(r.pol, cur))) {
      throw new ViewOnly(`This EDI is the plan of ${name} (previous port). The open plan already has the ${cur} loading plan, so it would be lost. Open the ${cur} EDI instead.`);
    }
    if (ediSources.some(s => same(portName(s.port ?? ''), cur))) {
      throw new ViewOnly(`This EDI is the plan of ${name} (previous port), but an EDI of ${cur} is already applied.`);
    }
  } else {
    throw new ViewOnly(`This EDI is for ${name || 'an unknown port'}${edi.voyage ? ` (voyage ${edi.voyage})` : ''}, the open plan is for ${cur || 'an unknown port'}. ` +
      `Only an EDI of ${cur}${prev ? ` or of the previous port ${prev}` : ''} can update it.`);
  }
  const lastSame = ediSources.filter(s => same(s.port, edi.port)).map(s => s.date ?? '').sort().pop();
  if (lastSame && edi.date && edi.date < lastSame) {
    throw new ViewOnly(`This EDI (${edi.date}) is older than the ${name} EDI already applied (${lastSame}).`);
  }

  const oldByCont = new Map(old.reefers.map(r => [r.cont, r]));
  const notes = new Map<string, string>();
  for (const r of old.reefers) if (r.posNote) notes.set(r.pos, r.posNote);

  const fromEdi: Reefer[] = [];
  for (const b of edi.boxes) {
    if (b.tmp === null) continue; // reefers not running (no set point) are not shown
    const o = oldByCont.get(b.cont);
    const { bay, row, tier } = parsePos(b.pos);
    const samePos = !!o && o.pos === b.pos;
    const manTemp = o?.manTemp ?? null;
    fromEdi.push({
      cont: b.cont, pos: b.pos, bay, row, tier,
      plugBay: samePos ? o!.plugBay : plugBayOf(bay),
      deck: samePos ? o!.deck : tier >= 80,
      pol: portName(b.pol), pod: portName(b.pod),
      temp: b.tmp, manTemp,
      // the manifest is the truth: any difference of the set point is a mismatch; no manifest = nothing to compare
      tempDiff: manTemp !== null && manTemp !== b.tmp,
      vent: o?.vent ?? null, hum: o?.hum ?? null, o2: o?.o2 ?? null, co2: o?.co2 ?? null,
      special: o?.special ?? '',
      attention: o?.attention ?? null,
      posNote: notes.get(b.pos) ?? '',
      restow: '',
      noManifest: o ? o.noManifest : true,
      dg: b.dgs.length ? b.dgs.map(d => ({ ...d })) : undefined,
    });
  }
  const inEdi = new Map(fromEdi.map(r => [r.cont, r]));

  const removed: EdiUpdate['removed'] = [];
  let reefers: Reefer[];
  if (stage === 'arrival') {
    reefers = fromEdi; // the workbook had only the arrival plan: the EDI replaces it
    for (const o of old.reefers) if (!inEdi.has(o.cont)) removed.push({ cont: o.cont, pos: o.pos });
  } else {
    // where each reefer was on arrival, as the workbook knew it (carried, restow, stayed on board)
    const arrival = new Map<string, { pos: string; pol: string; r: Reefer }>();
    for (const r of old.reefers) {
      if (r.carried) arrival.set(r.cont, { pos: r.pos, pol: r.pol, r });
      else if (r.arrPos || r.arrPol) arrival.set(r.cont, { pos: r.arrPos ?? r.pos, pol: r.arrPol ?? r.pol, r });
      else if (!same(r.pol, cur)) arrival.set(r.cont, { pos: r.pos, pol: r.pol, r });
    }
    for (const n of fromEdi) {
      const a = arrival.get(n.cont);
      const o = oldByCont.get(n.cont);
      if (a) {
        // same rule as the workbook: lifted and loaded back when the slot changed or the planner gave this port as POL
        if (a.pos !== n.pos) n.arrPos = a.pos;
        if (same(n.pol, cur) && !same(a.pol, cur)) n.arrPol = a.pol;
      }
      if (n.arrPos || n.arrPol) n.restow = o?.restow || 'AUTO';
      else if (o && o.pos === n.pos && !o.carried && !o.arrPos && !o.arrPol) n.restow = o.restow;
    }
    const carried: Reefer[] = [];
    for (const [cont, a] of arrival) {
      if (inEdi.has(cont)) continue;
      const { bay, row, tier } = parsePos(a.pos);
      const r = a.r;
      carried.push({
        ...r, pos: a.pos, bay, row, tier,
        plugBay: r.pos === a.pos ? r.plugBay : plugBayOf(bay), deck: r.pos === a.pos ? r.deck : tier >= 80,
        pol: a.pol, carried: true, restow: '', arrPos: undefined, arrPol: undefined,
        posNote: notes.get(a.pos) ?? r.posNote,
      });
      if (!same(r.pod, cur)) removed.push({ cont, pos: a.pos, note: `POD ${r.pod}: on board on arrival, not in the EDI. Kept to discharge here.` });
    }
    for (const o of old.reefers) {
      if (!o.carried && !arrival.has(o.cont) && !inEdi.has(o.cont)) removed.push({ cont: o.cont, pos: o.pos });
    }
    reefers = [...fromEdi, ...carried];
  }

  const ports = [...old.ports];
  for (const r of reefers) for (const p of [r.pol, r.pod]) if (p && !ports.some(x => same(x, p))) ports.push(p);
  const at = nowIso();
  const plan: Plan = {
    ...old,
    id: `${edi.fileName}@${at}`,
    reefers, ports,
    hasArrival: true, // carried reefers are worked out here (applyPlan must not add the old ones again)
    sources: [...sources, { kind: 'edi', name: edi.fileName, at, date: edi.date, port: edi.port.toUpperCase() }],
  };

  const added: EdiUpdate['added'] = [];
  const moved: EdiUpdate['moved'] = [];
  let podChanged = 0;
  for (const n of reefers) {
    if (n.carried) continue;
    const o = oldByCont.get(n.cont);
    if (!o) { added.push({ cont: n.cont, pos: n.pos }); continue; }
    if (o.pos !== n.pos) moved.push({ cont: n.cont, from: o.pos, to: n.pos });
    if (!same(o.pod, n.pod)) podChanged++;
  }
  return {
    edi: { fileName: edi.fileName, port: name, code: edi.port, date: edi.date, voyage: edi.voyage, version: edi.version, nextPort: portName(edi.nextPort) },
    stage, plan,
    total: reefers.filter(r => !r.carried).length,
    added, removed, moved,
    tempDiff: reefers.filter(r => !r.carried && r.tempDiff).length,
    tempDiffs: reefers.filter(r => !r.carried && r.tempDiff).sort((a, b) => a.pos.localeCompare(b.pos)).map(r => ({ cont: r.cont, pos: r.pos, bay: r.plugBay, set: r.temp, man: r.manTemp })),
    noManifest: reefers.filter(r => !r.carried && r.noManifest).length,
    podChanged,
    carried: reefers.filter(r => r.carried).length,
  };
}

/** One line for the log and the Plan tab. */
export function ediSummary(u: EdiUpdate): string {
  return `EDI ${u.edi.port} ${u.edi.date}: ${u.total} reefers, ${u.added.length} new, ${u.removed.length} removed, ${u.moved.length} moved` +
    (u.carried ? `, ${u.carried} to discharge` : '') + (u.tempDiff ? `, ${u.tempDiff} temp diff` : '') + (u.noManifest ? `, ${u.noManifest} no manifest` : '');
}

/** "xlsm 30.11 + EDI POE 01.12 08:15": where the plan on the phone came from. */
export function sourcesLine(p: Plan): string {
  const ediDate = (d: string) => { const m = /^\d{4}-(\d{2})-(\d{2})(?: (\d{2}:\d{2}))?/.exec(d); return m ? `${m[2]}.${m[1]}${m[3] ? ` ${m[3]}` : ''}` : d; };
  const isoDate = (iso: string) => { const d = new Date(iso); return isNaN(+d) ? '' : `${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}`; };
  return sourcesOf(p).map(s => s.kind === 'xlsm'
    ? `${/\.xlsx$/i.test(s.name) ? 'xlsx' : 'xlsm'} ${isoDate(s.date ?? s.at)}`
    : `EDI ${s.port ? (p.portMap?.[s.port] ?? s.port.slice(2)) : ''} ${ediDate(s.date ?? '')}`.replace(/\s+/g, ' ').trim()).join(' + ');
}
