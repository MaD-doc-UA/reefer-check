// Data model shared by the parser, the store and the UI.

export type SpecialType = 'CT' | 'CA' | 'PHA' | 'SF' | 'DG' | 'DG / PHA' | '';

/** Special kinds of the Special tab (one per reefer). */
export type SpecialKind = 'DG' | 'DGPHA' | 'PHA' | 'CT' | 'CA' | 'SF';
export const SPECIAL_KINDS: SpecialKind[] = ['DG', 'DGPHA', 'PHA', 'CT', 'CA', 'SF'];
export const SPECIAL_LABEL: Record<SpecialKind, string> = { DG: 'DG', DGPHA: 'DG / PHA', PHA: 'PHA', CT: 'CT', CA: 'CA', SF: 'Superfreezer' };

/** Words of the Special type: "DG / PHA" = both; PHARMA (workbooks before v36) = PHA, COT = CT. */
function typeWords(r: Reefer): string[] {
  return (r.special ?? '').toUpperCase().replace(/PHARMA/g, 'PHA').replace(/\bCOT\b/g, 'CT').split(/[^A-Z0-9]+/).filter(Boolean);
}

/** Pharmaceutical cargo: PHA or DG / PHA on the Special sheet. */
export function isPha(r: Reefer): boolean {
  return typeWords(r).includes('PHA');
}

/** Carries dangerous goods: DG or DG / PHA on the Special sheet, or DG lines in the EDI. */
export function isDg(r: Reefer): boolean {
  return typeWords(r).includes('DG') || !!r.dg?.length;
}

/**
 * Special kind of a reefer, or null. SF = Special sheet or set point <= -50 (it goes before DG: a DG superfreezer is SF);
 * CT / CA / PHA = Special sheet only (manifest); DG = Special sheet or DG lines in the EDI; DGPHA = both in one reefer.
 * Any other text on the Special sheet (OTHER) counts as PHA: yellow, short reminder.
 */
export function specialKind(r: Reefer): SpecialKind | null {
  const w = typeWords(r);
  const s = w.join(' ');
  const sf = r.temp !== null && r.temp <= -50;
  if (s === 'SF' || s === 'SUPERFREEZER' || sf) return 'SF';
  if (s === 'CT') return 'CT';
  if (s === 'CA') return 'CA';
  if (isPha(r)) return isDg(r) ? 'DGPHA' : 'PHA';
  if (s === 'DG' || (!s && r.dg?.length)) return 'DG';
  if (s) return 'PHA';
  return null;
}

/** Reminder after disconnect, hours: 30 min for SF / CA / CT / PHA / DG + PHA, the phone setting for DG and the rest. */
export function remindFor(r: Reefer | undefined, remindHours: number): number {
  const k = r ? specialKind(r) : null;
  return k && k !== 'DG' ? 0.5 : remindHours;
}

export interface Reefer {
  cont: string;          // full container number, e.g. ABCU1234567 (key for marks)
  pos: string;           // BBRRTT, 6 digits
  bay: number;           // physical bay from the position (odd = 20')
  row: number;
  tier: number;
  plugBay: number;       // bay group (even), same as the bay sheet in Excel
  deck: boolean;
  pol: string;
  pod: string;
  temp: number | null;   // BAP set point
  manTemp: number | null;// manifest set point
  tempDiff: boolean;
  vent: number | null;
  hum: number | null;
  o2: number | null;
  co2: number | null;
  special: SpecialType | string; // type from Special sheet ('' = none)
  attention: string | null;      // note from ATTENTION sheet (null = not listed)
  posNote: string;               // note from Notes sheet (any position note)
  restow: string;                // '' | AUTO | PLANNER | ABOVE PLANNER
  /** only in the arrival plan (DISCHARGE sheet, or the previous plan for old files): to discharge, not in the final plan */
  carried?: boolean;
  /** position in the arrival plan when it differs from pos (restow / moved) */
  arrPos?: string;
  /** POL in the arrival plan when the final plan gives it the current port as POL (restow re-planned by the planner) */
  arrPol?: string;
  /** came with an EDI update and is not in the workbook: no manifest data, temp = EDI set point */
  noManifest?: boolean;
  /** DG lines from the EDI (kept for the DG check planned later) */
  dg?: { cls: string; un: string; flash?: number; pg?: string; ems?: string }[];
}

/** Where the plan on the phone came from: the workbook, then EDI updates on top of it. */
export interface PlanSource {
  kind: 'xlsm' | 'edi';
  name: string;
  at: string;      // when it was opened on this phone (ISO)
  /** xlsm: export time (ISO); edi: message date as written in the file (terminal local time) */
  date?: string;
  port?: string;   // edi: LOC+5 code
}

export interface Plan {
  id: string;            // file name + import time
  fileName: string;
  importedAt: string;
  currentPort: string;
  ports: string[];       // voyage order where known
  reefers: Reefer[];
  slots: string[];       // all valid reefer positions (sheet positions), for drawing empty plugs
  /** the file had the arrival plan (sheet DISCHARGE, workbook v24+): carried reefers come from it */
  hasArrival?: boolean;
  /** EXPORT TO PHONE file: time of the export (ISO) */
  exportedAt?: string;
  /** exportedAt came with a zone marker (exact); without one it was read in the phone's zone and may be hours off */
  exportedZoned?: boolean;
  /** last CLOSE PORT in Excel (ISO): phone data older than this belongs to a closed port */
  cutoff?: string;
  /** EXPORT TO PHONE "PORT NO" (workbook v34): port number of this plan, +1 at every CLOSE PORT in Excel */
  portNo?: number;
  /** EDI 5-letter port codes -> workbook port names (PortGroups CODE / PORT) */
  portMap?: Record<string, string>;
  /** workbook, then EDI updates applied on this phone */
  sources?: PlanSource[];
}

export type Tag = 'problem' | 'out of range' | 'alarm' | 'no power' | 'damaged';
export const TAGS: Tag[] = ['problem', 'out of range', 'alarm', 'no power', 'damaged'];

/**
 * Life of a reefer at the electro team's hands:
 * connected (on board, plugged in) -> disconnected (unplugged, still on board) -> discharged (gone).
 * A restowed reefer can go discharged -> connected again.
 */
export type Status = 'connected' | 'disconnected' | 'discharged';

export interface Mark {
  /** true only while status is 'connected' (kept for older data and simple checks) */
  loaded: boolean;
  status?: Status;
  disconnectedAt?: string;
  disconnectedBy?: string;
  dischargedAt?: string;
  dischargedBy?: string;
  checkedPos?: string;   // position where the container was seen when marked
  foundBay?: number;     // bay group where it was physically found (if not the planned one)
  foundPos?: string;     // exact position where it was found (optional, BBRRTT)
  tags: Tag[];
  note: string;
  updatedAt: string;
  updatedBy?: string;
  /** port number (plan.portNo) of the port the last change was made at: Excel cuts older ports by it, not by the clock */
  pn?: number;
  loadedAt?: string;
  loadedBy?: string;
  /** UTC offset (minutes) of the phone's zone at loadedAt / disconnectedAt / dischargedAt (older data: none) */
  loadedTz?: number;
  disconnectedTz?: number;
  dischargedTz?: number;
  // filled by the merge when a new plan arrives
  movedFrom?: string;    // planned position before the new plan
  notInPlan?: boolean;   // marked container no longer in the plan
  /**
   * Time of the last change per group of fields (status / found place / tags / note).
   * Missing group = updatedAt (older data). Decides a merge only when the counters below cannot.
   */
  at?: Partial<Record<MarkGroup, string>>;
  /**
   * Version counter per group (Lamport): every change of a group sets it one above the highest seen,
   * so a merge takes each group from the later change whatever the phone clocks say. Missing = older data.
   */
  v?: GroupVersions;
  /** "In range" check (only meaningful while connected): who and when */
  inRange?: boolean;
  inRangeAt?: string;
  inRangeBy?: string;
  inRangeTz?: number;
}

export type MarkGroup = 'st' | 'found' | 'tags' | 'note' | 'rng';
export type GroupVersions = Partial<Record<MarkGroup, number>>;

/** Fields of each group (notInPlan is not here: every phone works it out from its own plan). */
export const MARK_GROUPS: Record<MarkGroup, (keyof Mark)[]> = {
  st: ['loaded', 'status', 'checkedPos', 'loadedAt', 'loadedBy', 'disconnectedAt', 'disconnectedBy', 'dischargedAt', 'dischargedBy', 'movedFrom',
    'loadedTz', 'disconnectedTz', 'dischargedTz'],
  found: ['foundBay', 'foundPos'],
  tags: ['tags'],
  note: ['note'],
  rng: ['inRange', 'inRangeAt', 'inRangeBy', 'inRangeTz'],
};

/** Tags that mean the reefer is not in range: they take the "In range" mark off. */
export const RANGE_OFF_TAGS: Tag[] = ['out of range', 'no power'];

/** In range now: marked, still connected, and no "out of range" / "no power" tag (a merge may bring one in later). */
export function isInRange(m: Mark | undefined): boolean {
  return !!m?.inRange && statusOf(m) === 'connected' && !m.tags.some(t => RANGE_OFF_TAGS.includes(t));
}

export type Marks = Record<string, Mark>;

export type LogAction =
  | 'loaded' | 'connected' | 'disconnected' | 'discharged' | 'unmarked'
  | 'found' | 'tag+' | 'tag-' | 'note' | 'plan' | 'merge' | 'remove' | 'port' | 'inrange+' | 'inrange-';

export function statusOf(m: Mark | undefined): Status | undefined {
  if (!m) return undefined;
  return m.status ?? (m.loaded ? 'connected' : undefined);
}

/** Disconnected longer than the reminder time and not yet confirmed as discharged. */
export function isOverdue(m: Mark | undefined, remindHours: number, now = Date.now()): boolean {
  return statusOf(m) === 'disconnected' && !!m?.disconnectedAt &&
    now - Date.parse(m.disconnectedAt) >= remindHours * 3600_000;
}

export function fmtElapsed(iso: string | undefined, now = Date.now()): string {
  if (!iso) return '';
  const min = Math.max(0, Math.floor((now - Date.parse(iso)) / 60000));
  const h = Math.floor(min / 60);
  return h ? `${h}h${String(min % 60).padStart(2, '0')}` : `${min}m`;
}

/** One line of the activity log (who did what and when). */
export interface LogEntry {
  t: string;        // ISO time (UTC)
  tz?: number;      // UTC offset of the phone's zone then, minutes (older lines: none)
  by: string;       // name typed on this phone (not an account)
  action: LogAction;
  cont?: string;
  pos?: string;     // planned position at that moment
  detail?: string;
  pn?: number;      // port number of the plan then (workbook v34 and later; older: none)
}

export const isDeckTier = (tier: number) => tier >= 80;

export function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

/** Plug bay (bay group) for any bay number - same rule as LOADING col P. */
export function plugBayOf(bay: number): number {
  if (bay % 2 === 0) return bay;
  return bay % 4 === 1 ? bay + 1 : bay - 1;
}

export function parsePos(pos: string): { bay: number; row: number; tier: number } {
  const p = pos.padStart(6, '0').slice(-6);
  return { bay: +p.slice(0, 2), row: +p.slice(2, 4), tier: +p.slice(4, 6) };
}

/** 20' slot side relative to the 40' bay: fore (lower bay no.) or aft. */
export function side20(bay: number, plugBay: number): 'fore' | 'aft' | null {
  if (bay % 2 === 0) return null;
  return bay < plugBay ? 'fore' : 'aft';
}

// ---------------------------------------------------------------- time zones
// Times are stored as ISO in UTC ("...Z"), so the moment is exact whatever the phone shows later. Next to a time the
// app keeps the UTC offset of the phone's time zone setting at that moment (minutes, UTC+8 = 480): the crew sets the
// zone by hand and changes it often, so a time is shown as it was on the clock then, with its zone ("14:05 UTC+8").

/** UTC offset of the phone's time zone setting (minutes east of UTC) at that moment; now by default. */
export function tzNow(d = new Date()): number {
  return -d.getTimezoneOffset();
}

/** A stored offset that can be used (older data has none). */
export function isTz(tz: unknown): tz is number {
  return typeof tz === 'number' && Number.isFinite(tz) && Math.abs(tz) <= 18 * 60;
}

/** "UTC+0", "UTC+8", "UTC-3:30" */
export function fmtTz(tz: number): string {
  if (!tz) return 'UTC+0';
  const a = Math.abs(tz);
  return `UTC${tz < 0 ? '-' : '+'}${Math.floor(a / 60)}${a % 60 ? ':' + pad2(a % 60) : ''}`;
}

/** Clock of that moment in the given zone (undefined = the phone's zone now): a Date to read with getUTC*. */
function wallClock(iso: string | undefined, tz?: number): { d: Date; tz: number } | null {
  if (!iso) return null;
  const ms = Date.parse(iso);
  if (isNaN(ms)) return null;
  const z = isTz(tz) ? tz : tzNow(new Date(ms));
  return { d: new Date(ms + z * 60_000), tz: z };
}

/**
 * Time as "yyyy-mm-dd hh:mm[:ss]" (Excel reads it the same way in every language), in the zone tz
 * (the offset stored with it; undefined = the phone's zone now, as older data; 0 = UTC).
 */
export function fmtLocal(iso: string | undefined, seconds = false, tz?: number): string {
  const w = wallClock(iso, tz);
  if (!w) return '';
  const d = w.d;
  return `${d.getUTCFullYear()}-${pad2(d.getUTCMonth() + 1)}-${pad2(d.getUTCDate())} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` +
    (seconds ? `:${pad2(d.getUTCSeconds())}` : '');
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "30 Nov 14:05 UTC+8": time on screen, in the zone stored with it (undefined = the phone's zone now). */
export function fmtWhen(iso: string | undefined, tz?: number, seconds = false): string {
  const w = wallClock(iso, tz);
  if (!w) return '';
  const d = w.d;
  return `${pad2(d.getUTCDate())} ${MONTHS[d.getUTCMonth()]} ${pad2(d.getUTCHours())}:${pad2(d.getUTCMinutes())}` +
    (seconds ? `:${pad2(d.getUTCSeconds())}` : '') + ` ${fmtTz(w.tz)}`;
}

/**
 * Warning when the phone clock does not fit the plan's export time: earlier than the export (the PC made the file
 * "in the future"), or more than 3 days after it (a plan is opened soon after EXPORT TO PHONE). Shown once, marks
 * are not blocked. An export time without a zone marker (older workbooks) was read in the phone's zone, so it may be
 * up to 14 h off: then only a bigger gap counts. '' = fine or no export time.
 */
export function clockWarning(p: Pick<Plan, 'exportedAt' | 'exportedZoned'>, now = Date.now()): string {
  const ex = p.exportedAt ? Date.parse(p.exportedAt) : NaN;
  if (isNaN(ex)) return '';
  const slack = (p.exportedZoned ? 10 : 14 * 60) * 60_000;
  const why = now < ex - slack ? 'is earlier than' : now > ex + 3 * 86400_000 + slack ? 'is more than 3 days after' : '';
  if (!why) return '';
  return `Phone clock looks wrong: ${fmtWhen(new Date(now).toISOString())} ${why} the plan export (${fmtWhen(p.exportedAt)}). ` +
    'Check the date, time and time zone in the phone settings: marks and the log get the phone time.';
}

/**
 * Activity log as CSV text (phone and PC sender use the same columns; the Excel macro reads them by header name).
 * TIME = clock of the phone at that moment (its zone then), UTC = the same moment in UTC, PORT NO = port number (newest, last).
 */
export function logCsv(log: LogEntry[]): string {
  const q = (s: string | undefined) => `"${(s ?? '').replace(/"/g, '""')}"`;
  const lines = ['TIME,BY,ACTION,CONTAINER,POSITION,DETAIL,UTC,PORT NO'];
  for (const e of log) lines.push([q(fmtLocal(e.t, true, e.tz)), q(e.by), q(e.action), q(e.cont), q(e.pos), q(e.detail), q(fmtLocal(e.t, true, 0)), q(e.pn !== undefined ? String(e.pn) : '')].join(','));
  return '﻿' + lines.join('\r\n');
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function emptyMark(): Mark {
  return { loaded: false, tags: [], note: '', updatedAt: nowIso() };
}

/** Worth keeping: has a status or something to look at. */
export function hasContent(m: Mark): boolean {
  return m.loaded || !!m.status || hasIssue(m);
}

export function hasIssue(m: Mark | undefined): boolean {
  return !!m && (m.tags.length > 0 || m.note.trim() !== '' || m.foundBay !== undefined || !!m.movedFrom || !!m.notInPlan);
}
