import { useState } from 'preact/hooks';
import { fmtElapsed, isDg, isInRange, isOverdue, isPha, remindFor, SPECIAL_KINDS, SPECIAL_LABEL, specialKind, statusOf, type Plan, type Reefer } from '../model';
import { forgetNotInPlan, useStore } from '../store';
import { layoutOf } from '../layout';
import { categoryOf, fmtPos, fmtTemp, isDone, passes, restowHere, placed, type Filter } from '../view';

export function BayList({ plan, filter, onBay, now, hl }: { plan: Plan; filter: Filter; onBay: (b: number) => void; now: number; hl?: Record<string, 'new' | 'moved'> }) {
  const { marks, settings } = useStore();
  const layout = layoutOf(plan);
  return (
    <div class="bay-list">
      {layout.bays.map(b => {
        const rs = plan.reefers.filter(r => placed(r, filter).plugBay === b && passes(r, filter));
        const done = rs.filter(r => isDone(marks[r.cont], filter)).length;
        const disc = rs.filter(r => statusOf(marks[r.cont]) === 'disconnected').length;
        const overdue = rs.filter(r => isOverdue(marks[r.cont], remindFor(r, settings.remindHours), now)).length;
        const issues = hl ? rs.filter(r => hl[r.cont]).length : rs.filter(r => { const m = marks[r.cont]; return m && (m.tags.length || m.note || m.foundBay !== undefined || m.movedFrom); }).length;
        const pct = rs.length ? Math.round((done / rs.length) * 100) : 0;
        return (
          <button class={`bay-tile ${rs.length === 0 ? 'none' : done === rs.length ? 'complete' : ''} ${overdue ? 'has-overdue' : ''}`} onClick={() => onBay(b)}>
            <span class="bay-name">{layout.label(b)}</span>
            <span class="bay-count">{done}/{rs.length}{disc > 0 ? <span class="disc-count"> · {disc} off</span> : null}</span>
            {(issues + overdue) > 0 && <span class="badge">{issues + overdue}</span>}
            <span class="bar"><span style={{ width: `${pct}%` }} /></span>
          </button>
        );
      })}
    </div>
  );
}

/** range = show the green "In range" dot (Special and Search lists) */
function ReeferRow({ r, onOpen, now, range, tdiff }: { r: Reefer; onOpen: (r: Reefer) => void; now?: number; range?: boolean; tdiff?: boolean }) {
  const { marks, plan } = useStore();
  const layout = layoutOf(plan);
  const m = marks[r.cont];
  const st = statusOf(m);
  return (
    <button class="list-item" onClick={() => onOpen(r)}>
      <i class={`dot c-${categoryOf(r)}`} />
      <span class="li-main">
        <b>{r.cont}{range && isInRange(m) ? <i class="range-dot" title="In range" /> : null}</b>
        <span class="muted">bay {layout.label(r.plugBay)} · {fmtPos(r.pos)} · {r.pol}→{r.pod} · {fmtTemp(r.temp)}{isPha(r) ? (isDg(r) ? ' · DG / PHA' : ' · PHA') : specialKind(r) === 'PHA' ? ` · ${r.special}` : specialKind(r) === 'SF' && isDg(r) ? ' · DG' : ''}{r.carried ? ' · arrival plan' : ''}</span>
        {tdiff && <span class="li-warn">Set <b>{fmtTemp(r.temp)}</b> / Manifest {fmtTemp(r.manTemp)}</span>}
        {st === 'disconnected' && <span class="li-warn">disconnected {fmtElapsed(m?.disconnectedAt, now)} ago by {m?.disconnectedBy || '?'}</span>}
        {m?.foundBay !== undefined && <span class="li-note">found {m.foundPos ? fmtPos(m.foundPos) : `in bay ${layout.label(m.foundBay)}`}</span>}
        {m && (m.tags.length > 0 || m.note) && <span class="li-note">{[...m.tags, m.note].filter(Boolean).join(' · ')}</span>}
      </span>
      {st === 'connected' && <span class="tick-big">✓</span>}
      {st === 'discharged' && <span class="tick-big gone-mark">↓</span>}
    </button>
  );
}

export function Search({ plan, onOpen, bay }: { plan: Plan; onOpen: (r: Reefer) => void; bay: number }) {
  const [q, setQ] = useState('');
  const needle = q.replace(/\s+/g, '').toUpperCase();
  const res = needle.length >= 3 ? plan.reefers.filter(r => r.cont.includes(needle) || r.pos.startsWith(needle)).slice(0, 50) : [];
  return (
    <div class="search">
      <input
        type="search"
        inputMode="text"
        autoFocus
        placeholder="Container no. (last 4+ digits) or position"
        value={q}
        onInput={e => setQ((e.target as HTMLInputElement).value)}
      />
      {bay >= 0 && <p class="muted small">Checking bay {layoutOf(plan).label(bay)}: open a result to mark it as found in this bay.</p>}
      {needle.length > 0 && needle.length < 3 && <p class="muted">Type at least 3 characters.</p>}
      {needle.length >= 3 && res.length === 0 && <p class="muted">Not in the plan. If the container is on board, note it on the bay where you found it.</p>}
      {res.map(r => <ReeferRow r={r} onOpen={onOpen} range />)}
    </div>
  );
}

export function Issues({ plan, filter, onOpen, now }: { plan: Plan; filter: Filter; onOpen: (r: Reefer) => void; now: number }) {
  const { marks, settings } = useStore();
  const byCont = new Map(plan.reefers.map(r => [r.cont, r]));
  const rs = (pred: (r: Reefer) => boolean) => plan.reefers.filter(r => passes(r, filter) && pred(r));
  // overdue and disconnected are shown whatever the filter: they must not be forgotten
  const byTime = (a: Reefer, b: Reefer) => (marks[a.cont]?.disconnectedAt ?? '').localeCompare(marks[b.cont]?.disconnectedAt ?? '');
  const overdue = plan.reefers.filter(r => isOverdue(marks[r.cont], remindFor(r, settings.remindHours), now)).sort(byTime);
  const waiting = plan.reefers.filter(r => statusOf(marks[r.cont]) === 'disconnected' && !isOverdue(marks[r.cont], remindFor(r, settings.remindHours), now)).sort(byTime);
  const moved = rs(r => !!marks[r.cont]?.movedFrom);
  const found = rs(r => marks[r.cont]?.foundBay !== undefined);
  const noted = rs(r => { const m = marks[r.cont]; return !!m && (m.tags.length > 0 || m.note.trim() !== ''); });
  const notInPlan = Object.entries(marks).filter(([c, m]) => m.notInPlan && !byCont.has(c));
  const attention = rs(r => r.attention !== null);
  // set point differs from the manifest: shown whatever the filter, like overdue (carried reefers are not compared)
  const tdiff = plan.reefers.filter(r => r.tempDiff && !r.carried).sort((a, b) => a.pos.localeCompare(b.pos));
  const restow = rs(r => restowHere(r, filter));

  const section = (title: string, list: Reefer[], hint?: string, cls = '', td = false) => list.length > 0 && (
    <div class={`card ${cls}`}>
      <h3>{title} <span class="muted">({list.length})</span></h3>
      {hint && <p class="muted small">{hint}</p>}
      {list.map(r => <ReeferRow r={r} onOpen={onOpen} now={now} tdiff={td} />)}
    </div>
  );

  const anything = overdue.length + waiting.length + moved.length + notInPlan.length + found.length + noted.length +
    attention.length + tdiff.length + restow.length;

  return (
    <div class="issues">
      {section('Disconnected too long: confirm discharge', overdue, `Unplugged but not confirmed off board. Check that they were really lifted. Reminder: SF / CA / CT / PHA after 30 min, others after ${settings.remindHours} h.`, 'card-alert')}
      {section('Disconnected, waiting for discharge', waiting)}
      {section('Position changed after new plan', moved, 'You marked these before the plan changed. Check them again.')}
      {notInPlan.length > 0 && (
        <div class="card">
          <h3>Marked but not in the new plan <span class="muted">({notInPlan.length})</span></h3>
          {notInPlan.map(([c, m]) => (
            <div class="list-item">
              <span class="li-main"><b>{c}</b><span class="muted">{statusOf(m) ? `was ${statusOf(m)}` : ''} {[...m.tags, m.note].filter(Boolean).join(' · ')}</span></span>
              <button class="small-btn" onClick={() => forgetNotInPlan(c)}>Remove</button>
            </div>
          ))}
        </div>
      )}
      {section('Found in another bay', found)}
      {section('Your notes and tags', noted)}
      {section('Attention list (Excel)', attention)}
      {section('Set point differs from manifest', tdiff, undefined, '', true)}
      {section('Restow', restow)}
      {!anything && <p class="muted">Nothing to show for this filter.</p>}
    </div>
  );
}

/** Special reefers of the whole plan (no LOAD / DISCH filter), by kind; a discharged one leaves the list. */
export function Special({ plan, onOpen, now }: { plan: Plan; onOpen: (r: Reefer) => void; now: number }) {
  const { marks } = useStore();
  const live = plan.reefers.filter(r => statusOf(marks[r.cont]) !== 'discharged');
  const groups = SPECIAL_KINDS.map(k => ({ k, list: live.filter(r => specialKind(r) === k).sort((a, b) => a.pos.localeCompare(b.pos)) }));
  const total = groups.reduce((a, g) => a + g.list.length, 0);
  const inRange = live.filter(r => specialKind(r) && isInRange(marks[r.cont])).length;
  return (
    <div class="issues special-list">
      <div class="special-sum">
        {groups.map(g => <span class={g.list.length ? '' : 'muted'}>{SPECIAL_LABEL[g.k]} <b>{g.list.length}</b></span>)}
      </div>
      {total > 0 && <p class="muted small">Whole plan, any port. In range: {inRange}/{total}. Reminder after disconnect: 30 min (DG: as set on the Plan tab).</p>}
      {groups.map(g => g.list.length > 0 && (
        <div class="card">
          <h3>{SPECIAL_LABEL[g.k]} <span class="muted">({g.list.length})</span></h3>
          {g.list.map(r => <ReeferRow r={r} onOpen={onOpen} now={now} range />)}
        </div>
      ))}
      {!total && <p class="muted">No special reefers in this plan.</p>}
    </div>
  );
}
