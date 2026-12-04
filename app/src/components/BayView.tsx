import { DECK_TIERS, HOLD_TIERS, ROWS_ORDER, bayGroupLabel, fmtElapsed, isInRange, isOverdue, pad2, RANGE_OFF_TAGS, remindFor, plugBayOf, statusOf, type Plan, type Reefer, type Status } from '../model';
import { setInRange, setStatus, useStore } from '../store';
import { categoryOf, isDone, passes, restowHere, shortNo, type Filter } from '../view';
import { bayCells, cellKey, type CellData } from '../bayCells';

interface Props {
  plan: Plan;
  bay: number;
  filter: Filter;
  quickMark: boolean;
  /** "In range" taps: a connected reefer gets / loses the mark, any other opens the card */
  rangeMode?: boolean;
  onOpen: (r: Reefer) => void;
  onBay: (bay: number) => void;
  now: number;
  /** PRELIM view of an EDI: what is new / moved against the open plan; taps only show the box */
  hl?: Record<string, 'new' | 'moved'>;
  readOnly?: boolean;
}

/** Quick mark: the next step for the mode (undo only through the card). */
function nextStatus(cur: Status | undefined, mode: Filter['mode']): Status | undefined | null {
  if (mode === 'pod') {
    if (cur === undefined || cur === 'connected') return 'disconnected';
    if (cur === 'disconnected') return 'discharged';
    return null; // discharged: open the card instead
  }
  if (cur === undefined || cur === 'discharged') return 'connected';
  if (cur === 'connected' && mode === 'pol') return undefined; // toggle off, as before
  return null;
}

export function BayView({ plan, bay, filter, quickMark, rangeMode, onOpen, onBay, now, hl, readOnly }: Props) {
  const { marks, settings } = useStore();
  const { cells, inBay } = bayCells(plan, bay, filter);
  const key = cellKey;

  const shown = inBay.filter(r => passes(r, filter));
  const done = shown.filter(r => isDone(marks[r.cont], filter)).length;
  const connected = shown.filter(r => statusOf(marks[r.cont]) === 'connected');
  const inRange = connected.filter(r => isInRange(marks[r.cont])).length;
  const foundHere = Object.entries(marks).filter(([, m]) => m.foundBay === bay);

  const usedRows = ROWS_ORDER.filter(row => [...DECK_TIERS, ...HOLD_TIERS].some(t => cells.get(key(row, t))?.slot));
  const tiersWith = (tiers: number[]) => tiers.filter(t => usedRows.some(row => cells.get(key(row, t))?.slot));

  const tap = (r: Reefer) => {
    if (rangeMode && !readOnly) {
      const m = marks[r.cont];
      // a tag "out of range" / "no power" must be taken off in the card first
      if (statusOf(m) === 'connected' && !m!.tags.some(t => RANGE_OFF_TAGS.includes(t))) { setInRange(r.cont, r.pos, !isInRange(m)); return; }
      onOpen(r);
      return;
    }
    if (quickMark && !readOnly) {
      const next = nextStatus(statusOf(marks[r.cont]), filter.mode);
      if (next !== null) { setStatus(r.cont, r.pos, next); return; }
    }
    onOpen(r);
  };

  /**
   * One container in a slot. size20 = 'F' / 'A' for a 20' (fore / aft half of the 40' bay).
   * half = two 20's share the slot, so each gets half the height.
   */
  const box = (r: Reefer, size20?: 'F' | 'A', half = false) => {
    const m = marks[r.cont];
    const st = statusOf(m);
    const cls = [
      half ? 'half' : 'full', `c-${categoryOf(r)}`,
      st === 'connected' ? 'loaded' : '', st === 'disconnected' ? 'disc' : '', st === 'discharged' ? 'gone' : '',
      isOverdue(m, remindFor(r, settings.remindHours), now) ? 'overdue' : '',
      restowHere(r, filter) ? 'restow' : '', r.tempDiff ? 'tdiff' : '',
      hl?.[r.cont] ? `pv-${hl[r.cont]}` : '',
      m && (m.tags.length || m.note || m.foundBay !== undefined || m.movedFrom) ? 'issue' : '',
    ].join(' ');
    return (
      <button class={cls} onClick={() => tap(r)} title={`${r.cont} ${r.pol}-${r.pod}${size20 ? ` 20' ${size20 === 'F' ? 'fore' : 'aft'}` : ''}`}>
        <span class="no">{shortNo(r.cont)}</span>
        {!half && (st === 'disconnected'
          ? <span class="pod elapsed">{fmtElapsed(m?.disconnectedAt, now)}</span>
          : <span class="pod">{r.pod}</span>)}
        {size20 && <span class="t20">{half ? size20 : `20${size20}`}</span>}
        {st === 'connected' && (isInRange(m) ? <span class="range-dot cell-dot" title="In range" /> : <span class="tick">✓</span>)}
        {st === 'discharged' && <span class="tick gone-mark">↓</span>}
      </button>
    );
  };

  const slotContent = (c: CellData) => {
    if (c.c40) return box(c.c40);
    if (c.fore && c.aft) return <div class="split">{box(c.fore, 'F', true)}{box(c.aft, 'A', true)}</div>;
    if (c.fore) return box(c.fore, 'F');
    if (c.aft) return box(c.aft, 'A');
    return null;
  };

  const grid = (tiers: number[], label: string) => tiers.length > 0 && (
    <div class="grid-block">
      <div class="grid-label">{label}</div>
      <div class="grid-scroll">
        <table class="bay-grid">
          <thead>
            <tr><th />{usedRows.map(row => <th>{pad2(row)}</th>)}<th /></tr>
          </thead>
          <tbody>
            {tiers.map(t => (
              <tr>
                <th>{pad2(t)}</th>
                {usedRows.map(row => {
                  const c = cells.get(key(row, t));
                  if (!c?.slot) return <td class="noslot" />;
                  return (
                    <td class="slot">{slotContent(c)}</td>
                  );
                })}
                <th class="tier-r">{pad2(t)}</th>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );

  return (
    <div class="bay-view">
      <div class="bay-head">
        <button class="icon-btn" onClick={() => onBay(-1)} aria-label="All bays">‹</button>
        <h2>Bay {bayGroupLabel(bay)}</h2>
        {inRange > 0 && <span class="range-count"><i class="range-dot" />In range {inRange}/{connected.length}</span>}
        <span class="progress-text">{done}/{shown.length}</span>
      </div>
      {grid(tiersWith(DECK_TIERS), 'DECK')}
      {grid(tiersWith(HOLD_TIERS), 'HOLD')}
      <p class="muted small">
        {plan.slots.some(p => { const b = +p.slice(0, 2); return b % 2 === 1 && plugBayOf(b) === bay; }) &&
          `20A / 20F = 20' container aft (${pad2(bay + 1)}) / fore (${pad2(bay - 1)}). Two 20's in one slot are shown one above the other. `}
        {filter.mode === 'board' && 'Reefers on board now: those that travel on past this port by the plan, plus anything marked Connected here. Disconnected / discharged are in DISCH; ALL shows the whole plan.'}
        {(filter.mode === 'pol' || filter.mode === 'pod') && filter.port && `Only ${filter.mode === 'pol' ? 'LOAD' : 'DISCH'} ${filter.port} reefers are shown; ALL shows the whole ship.`}
      </p>
      {foundHere.length > 0 && (
        <div class="card">
          <h3>Found in this bay (planned elsewhere)</h3>
          {foundHere.map(([c, m]) => {
            const r = plan.reefers.find(x => x.cont === c);
            const at = m.foundPos ? `found ${m.foundPos.slice(0, 2)} ${m.foundPos.slice(2, 4)} ${m.foundPos.slice(4, 6)} · ` : '';
            return r
              ? <button class="list-item" onClick={() => onOpen(r)}><b>{c}</b> <span class="muted">{at}plan: {r.pos.slice(0, 2)} {r.pos.slice(2, 4)} {r.pos.slice(4, 6)}</span></button>
              : <div class="list-item">{c}</div>;
          })}
        </div>
      )}
    </div>
  );
}
