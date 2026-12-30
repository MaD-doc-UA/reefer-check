// An EDI (BAPLIE) opened on top of the plan: the summary with Cancel / View only / Apply, and the read-only PRELIM view.
import { useState } from 'preact/hooks';
import { type Reefer } from '../model';
import { layoutOf } from '../layout';
import { applyEdiUpdate, cancelEdi, showPrelim } from '../store';
import type { EdiUpdate } from '../ediUpdate';
import { fmtPos, fmtTemp, type Filter } from '../view';
import { BayList } from './Lists';
import { BayView } from './BayView';
import { Overview } from './Overview';

export function EdiDialog({ u, onApplied }: { u: EdiUpdate; onApplied: (msg: string) => void }) {
  const e = u.edi;
  const stage = u.stage === 'final'
    ? `Plan of ${e.port} (this port): what stays on board and what is loaded.`
    : `Plan of ${e.port} (previous port): what came on board. The loading plan of this port is not there yet.`;
  return (
    <div class="sheet-backdrop center-modal">
      <div class="sheet edi-dialog">
        <h2>EDI {e.port}</h2>
        <p class="muted small">{e.date}{e.voyage ? ` · voyage ${e.voyage}` : ''}{e.nextPort ? ` · next ${e.nextPort}` : ''} · {e.fileName}</p>
        {u.viewOnly ? (
          <>
            <div class="warn small"><b>View only.</b> {u.viewOnly}</div>
            <div class="facts"><div><span>Reefers in this EDI</span><b>{u.total}</b></div></div>
            <p class="muted small">You can look at this EDI as bays. The plan on this phone does not change.</p>
            <div class="edi-actions">
              <button class="small-btn" onClick={cancelEdi}>Cancel</button>
              <button class="small-btn primary" onClick={() => showPrelim(true)}>View only</button>
            </div>
          </>
        ) : <>
        <p class="small">{stage}</p>
        <div class="facts">
          <div><span>Reefers</span><b>{u.total}</b></div>
          <div><span>New (not in the open plan)</span><b>{u.added.length}</b></div>
          <div><span>Moved to another slot</span><b>{u.moved.length}</b></div>
          <div><span>Removed (not in the EDI)</span><b class={u.removed.length ? 'bad' : ''}>{u.removed.length}</b></div>
          {u.podChanged > 0 && <div><span>POD changed</span><b>{u.podChanged}</b></div>}
          {u.carried > 0 && <div><span>To discharge here (arrival plan)</span><b>{u.carried}</b></div>}
          {u.tempDiff > 0 && <div><span>Set point differs from manifest (list below)</span><b class="bad">{u.tempDiff}</b></div>}
          {u.noManifest > 0 && <div><span>Not in the workbook (no manifest data)</span><b>{u.noManifest}</b></div>}
        </div>
        {u.tempDiffs.length > 0 && (
          <div class="warn">
            <b>Set point differs from manifest:</b>
            <div class="tdiff-list">
              {u.tempDiffs.map(t => (
                <div class="small">bay {layoutOf(u.plan).label(t.bay)} · {fmtPos(t.pos)} · {t.cont} · Set <b class="bad">{fmtTemp(t.set)}</b> / Manifest {fmtTemp(t.man)}</div>
              ))}
            </div>
          </div>
        )}
        {u.removed.length > 0 && (
          <div class="warn">
            <b>Removed:</b>
            {u.removed.map(r => <div class="small">{r.cont} · {fmtPos(r.pos)}{r.note ? ` · ${r.note}` : ''}</div>)}
          </div>
        )}
        <p class="muted small">Apply: the plan on this phone becomes the EDI plan, marks are kept. Vent, humidity, specials, notes and manifest temp stay from the workbook.</p>
        <div class="edi-actions">
          <button class="small-btn" onClick={cancelEdi}>Cancel</button>
          <button class="small-btn" onClick={() => showPrelim(true)}>View only</button>
          <button class="small-btn primary" onClick={() => onApplied(applyEdiUpdate())}>Apply update</button>
        </div>
        </>}
      </div>
    </div>
  );
}

/** PRELIM: the EDI plan as bays, read-only and not saved. New / moved boxes are coloured; removed ones are listed. */
export function PrelimView({ u, now }: { u: EdiUpdate; now: number }) {
  const [bay, setBay] = useState(-1);
  const [sel, setSel] = useState<Reefer | null>(null);
  const [overview, setOverview] = useState(false);
  const hl: Record<string, 'new' | 'moved'> = {};
  for (const a of u.added) hl[a.cont] = 'new';
  for (const m of u.moved) hl[m.cont] = 'moved';
  const from = new Map(u.moved.map(m => [m.cont, m.from]));
  const filter: Filter = { mode: 'all', port: '', planPort: u.plan.currentPort, ports: u.plan.ports };
  return (
    <div class="prelim-screen">
      <div class="prelim-banner">
        <span><b>PRELIM, view only</b> · EDI {u.edi.port} {u.edi.date}</span>
        <button class="small-btn" onClick={() => showPrelim(false)}>Close</button>
      </div>
      <p class="muted small pad-x">
        {u.viewOnly
          ? <>EDI only (not compared with the workbook) · </>
          : <><span class="pv-sample pv-new">new</span> <span class="pv-sample pv-moved">moved</span> · </>}
        nothing here is saved and nothing can be marked.
      </p>
      {bay < 0
        ? <>
            <div class="seg layout-seg prelim-layout">
              <button class={overview ? '' : 'on'} onClick={() => setOverview(false)}>Tiles</button>
              <button class={overview ? 'on' : ''} onClick={() => setOverview(true)}>Overview</button>
            </div>
            {overview
              ? <div class="pad-x"><Overview plan={u.plan} filter={filter} onBay={setBay} hl={hl} /></div>
              : <BayList plan={u.plan} filter={filter} onBay={setBay} now={now} hl={hl} />}
          </>
        : <BayView plan={u.plan} bay={bay} filter={filter} quickMark={false} onOpen={setSel} onBay={b => { setBay(b); setSel(null); }} now={now} hl={hl} readOnly />}
      {sel && (
        <div class="card prelim-sel">
          <b>{sel.cont}</b>
          <div class="small">{fmtPos(sel.pos)} · bay {layoutOf(u.plan).label(sel.plugBay)} · {sel.pol}→{sel.pod} · {fmtTemp(sel.temp)}</div>
          {hl[sel.cont] === 'new' && <div class="small">New: not in the open plan{sel.noManifest ? ', no manifest data' : ''}.</div>}
          {from.has(sel.cont) && <div class="small">Moved from {fmtPos(from.get(sel.cont)!)}.</div>}
          {sel.tempDiff && <div class="small bad">Manifest temp {fmtTemp(sel.manTemp)}: differs.</div>}
          <button class="small-btn" onClick={() => setSel(null)}>OK</button>
        </div>
      )}
      {u.removed.length > 0 && (
        <div class="card">
          <h3>Removed (not in the EDI)</h3>
          {u.removed.map(r => <div class="small">{r.cont} · {fmtPos(r.pos)}{r.note ? ` · ${r.note}` : ''}</div>)}
        </div>
      )}
    </div>
  );
}
