import { useState } from 'preact/hooks';
import { RANGE_OFF_TAGS, SPECIAL_LABEL, TAGS, fmtElapsed, fmtWhen, isDg, isInRange, isPha, pad2, isDeckTier, plugBayOf, specialKind, statusOf, type Reefer, type Status, type Tag } from '../model';
import { markFound, setInRange, setNote, setStatus, setTags, useStore } from '../store';
import { layoutOf } from '../layout';
import { CATEGORY_LABEL, categoryOf, fmtNum, fmtPos, fmtTemp, type Filter } from '../view';

interface Props {
  reefer: Reefer;
  contextBay: number | null; // bay the user is checking right now
  mode: Filter['mode'];
  /** restow in the selected port (main button Reconnect after discharge) */
  restow: boolean;
  onClose: () => void;
}

/** Ask once for permission to show reminders as system notifications. */
function askNotifyPermission() {
  try {
    if ('Notification' in window && Notification.permission === 'default') Notification.requestPermission().catch(() => undefined);
  } catch { /* ignore */ }
}

interface Action { label: string; to: Status | undefined; kind: 'main' | 'alt' | 'undo' }

/** Buttons for the current status in the current mode. */
function actionsFor(status: Status | undefined, mode: Filter['mode'], restow: boolean): Action[] {
  const load = mode === 'pol';
  const disch = mode === 'pod';
  switch (status) {
    case undefined:
      if (load) return [{ label: 'Connected', to: 'connected', kind: 'main' }];
      if (disch) return [{ label: 'Disconnected', to: 'disconnected', kind: 'main' }, { label: 'Connected', to: 'connected', kind: 'alt' }];
      return [{ label: 'Connected', to: 'connected', kind: 'main' }, { label: 'Disconnected', to: 'disconnected', kind: 'alt' }];
    case 'connected':
      return load
        ? [{ label: '✓ Connected · undo', to: undefined, kind: 'undo' }]
        : [{ label: 'Disconnected', to: 'disconnected', kind: 'main' }, { label: '✓ Connected · undo', to: undefined, kind: 'undo' }];
    case 'disconnected':
      return [
        { label: 'Discharged (off board)', to: 'discharged', kind: 'main' },
        { label: 'Reconnect', to: 'connected', kind: 'alt' },
      ];
    case 'discharged':
      return [
        { label: restow ? 'Reconnect (restow loaded back)' : 'Reconnect (loaded back)', to: 'connected', kind: restow ? 'main' : 'alt' },
        { label: '↓ Discharged · undo', to: 'disconnected', kind: 'undo' },
      ];
  }
}

const fmtTime = fmtWhen;

/** Valid slots of a bay group split into tier -> row -> slot (40' / 20' fore / 20' aft). */
function slotTree(slots: string[], bay: number, rowOrder: number[]) {
  const inBay = slots.filter(p => plugBayOf(+p.slice(0, 2)) === bay);
  const tiers = [...new Set(inBay.map(p => +p.slice(4, 6)))].sort((a, b) => b - a);
  const rowsAt = (tier: number) =>
    rowOrder.filter(r => inBay.some(p => +p.slice(4, 6) === tier && +p.slice(2, 4) === r));
  const sizesAt = (tier: number, row: number) =>
    inBay
      .filter(p => +p.slice(4, 6) === tier && +p.slice(2, 4) === row)
      .sort()
      .map(p => {
        const b = +p.slice(0, 2);
        return { pos: p, label: b % 2 ? (b < bay ? `20' fore (${pad2(b)})` : `20' aft (${pad2(b)})`) : `40' (${pad2(b)})` };
      });
  return { tiers, rowsAt, sizesAt };
}

export function ContainerSheet({ reefer: r, contextBay, mode, restow, onClose }: Props) {
  const { marks, plan, log } = useStore();
  const m = marks[r.cont];
  const st = statusOf(m);
  const [note, setNoteText] = useState(m?.note ?? '');
  const [picking, setPicking] = useState(false);
  const [bay, setBay] = useState<number>(contextBay ?? r.plugBay);
  const [tier, setTier] = useState<number>(0);
  const [row, setRow] = useState<number>(-1);
  const [pos, setPos] = useState<string>('');
  const cat = categoryOf(r);
  const kind = specialKind(r);
  // special reefers by their Special-tab kind (a DG superfreezer: "Superfreezer · DG"), the rest as the Overview colours
  const typeText = kind
    ? (kind === 'PHA' && !isPha(r) ? `Special (${r.special})` : SPECIAL_LABEL[kind]) + (kind === 'SF' && isDg(r) ? ' · DG' : '') + (kind === 'SF' && isPha(r) ? ' · PHA' : '')
    : CATEGORY_LABEL[cat];
  const inRange = isInRange(m);
  const rangeBlocked = st === 'connected' && !!m?.tags.some(t => RANGE_OFF_TAGS.includes(t));
  const otherBay = contextBay !== null && contextBay !== r.plugBay;
  const history = log.filter(e => e.cont === r.cont).slice(-20).reverse();
  const layout = layoutOf(plan);
  const tree = slotTree(plan?.slots ?? [], bay, layout.rows);
  const rows = tier ? tree.rowsAt(tier) : [];
  const sizes = tier && row >= 0 ? tree.sizesAt(tier, row) : [];
  const pickTier = (t: number) => { setTier(t); setRow(-1); setPos(''); };
  const pickRow = (rw: number) => {
    setRow(rw);
    const s = rw >= 0 ? tree.sizesAt(tier, rw) : [];
    // one possible slot: take it; 40' + 20's: prefer the same size as planned
    const planned20 = r.bay % 2 === 1;
    const pref = s.find(x => (+x.pos.slice(0, 2) % 2 === 1) === planned20) ?? s[0];
    setPos(pref ? pref.pos : '');
  };

  const toggleTag = (t: Tag) => {
    const tags = m?.tags ?? [];
    setTags(r.cont, tags.includes(t) ? tags.filter(x => x !== t) : [...tags, t]);
  };
  const close = () => { setNote(r.cont, note); onClose(); };
  const startPick = (b: number) => { setBay(b); setTier(0); setRow(-1); setPos(''); setPicking(true); };
  const confirmFound = () => {
    markFound(r.cont, r.pos, bay, pos || undefined);
    setPicking(false);
  };

  return (
    <div class="sheet-backdrop" onClick={close}>
      <div class="sheet" role="dialog" aria-label={r.cont} onClick={e => e.stopPropagation()}>
        <div class="sheet-head">
          <div>
            <div class="cont-no">{r.cont.slice(0, 4)} <b>{r.cont.slice(4)}</b></div>
            <div class="muted">Bay {layout.label(r.plugBay)} · pos {fmtPos(r.pos)} · {r.deck ? 'DECK' : 'HOLD'}</div>
          </div>
          <button class="icon-btn" onClick={close} aria-label="Close">✕</button>
        </div>

        <div class="facts">
          <div><span>POL → POD</span><b>{r.pol} → {r.pod}</b></div>
          <div><span>Set temp</span><b class={r.tempDiff ? 'bad' : ''}>{fmtTemp(r.temp)}</b></div>
          {r.tempDiff && <div><span>Manifest temp</span><b class="bad">{fmtTemp(r.manTemp)} (differs)</b></div>}
          <div><span>Vent / Hum</span><b>{fmtNum(r.vent) || '0'} / {fmtNum(r.hum) || '0'}</b></div>
          {((r.o2 ?? 0) > 0 || (r.co2 ?? 0) > 0) && <div><span>O2 / CO2</span><b>{fmtNum(r.o2)} / {fmtNum(r.co2)} %</b></div>}
          <div><span>Type</span><b><i class={`dot c-${cat}`} />{typeText}</b></div>
          {r.dg?.length ? <div><span>DG</span><b>{r.dg.map(d => `class ${d.cls}${d.un ? ` · UN ${d.un}` : ''}`).join(', ')}</b></div> : null}
          {r.noManifest && <div><span>Manifest</span><b class="bad">not in the workbook: set point from the EDI</b></div>}
          {r.attention !== null && <div><span>Attention</span><b>{r.attention || 'listed'}</b></div>}
          {r.posNote && <div><span>Position note</span><b>{r.posNote}</b></div>}
          {r.restow && <div><span>Restow</span><b class="bad">{r.restow}</b></div>}
          {r.carried && <div><span>Plan</span><b>arrival plan only, to discharge</b></div>}
          {r.arrPos && <div><span>Arrival pos</span><b class="bad">{fmtPos(r.arrPos)} (moved)</b></div>}
          {r.arrPol && <div><span>Arrival POL</span><b class="bad">{r.arrPol} (restow, new POL)</b></div>}
        </div>

        {m?.movedFrom && <div class="warn">Plan changed: you checked it at {fmtPos(m.movedFrom)}, new plan says {fmtPos(r.pos)}. Check again.</div>}
        {m?.foundBay !== undefined && (
          <div class="warn">
            Found {m.foundPos ? `at ${fmtPos(m.foundPos)} (bay ${layout.label(m.foundBay)})` : `in bay ${layout.label(m.foundBay)}`}, plan says {fmtPos(r.pos)}.
          </div>
        )}

        <div class="status-line">
          {st === 'connected' && <span class="st st-connected">● Connected</span>}
          {st === 'disconnected' && <span class="st st-disconnected">● Disconnected {fmtElapsed(m?.disconnectedAt)} ago</span>}
          {st === 'discharged' && <span class="st st-discharged">● Discharged</span>}
          {!st && <span class="st">○ No status</span>}
        </div>
        {actionsFor(st, mode, restow).map(a => (
          <button
            class={`big-btn ${a.kind === 'undo' ? 'on' : a.kind === 'alt' ? 'alt' : ''} ${a.to === 'disconnected' && a.kind === 'main' ? 'warn-btn' : ''}`}
            onClick={() => { if (a.to === 'disconnected') askNotifyPermission(); setStatus(r.cont, r.pos, a.to); }}
          >
            {a.label}
          </button>
        ))}
        {st === 'connected' && (
          <button class={`big-btn range-btn ${inRange ? 'on' : 'alt'}`} disabled={rangeBlocked} onClick={() => setInRange(r.cont, r.pos, !inRange)}>
            {inRange ? <><i class="range-dot" />In range · undo</> : 'In range'}
          </button>
        )}
        {rangeBlocked && <p class="muted small center">Tag "out of range" / "no power" is set: remove it to mark In range.</p>}
        <div class="muted small center stamps">
          {m?.loadedAt && <span>connected by {m.loadedBy || '?'} · {fmtTime(m.loadedAt, m.loadedTz)}</span>}
          {inRange && m?.inRangeAt && <span>in range by {m.inRangeBy || '?'} · {fmtTime(m.inRangeAt, m.inRangeTz)}</span>}
          {m?.disconnectedAt && <span>disconnected by {m.disconnectedBy || '?'} · {fmtTime(m.disconnectedAt, m.disconnectedTz)}</span>}
          {m?.dischargedAt && <span>discharged by {m.dischargedBy || '?'} · {fmtTime(m.dischargedAt, m.dischargedTz)}</span>}
        </div>

        {!picking && (
          <>
            {otherBay && (
              <button class="big-btn alt" onClick={() => startPick(contextBay!)}>Found here in bay {layout.label(contextBay!)}…</button>
            )}
            <button class="link-btn" onClick={() => startPick(contextBay ?? r.plugBay)}>Not in its planned slot? Set where it was found</button>
          </>
        )}

        {picking && (
          <div class="card pick">
            <h3>Where was it found?</h3>
            <div class="row-inline">
              <label class="muted" for="pickBay">Bay</label>
              <select id="pickBay" value={bay} onChange={e => { setBay(+(e.target as HTMLSelectElement).value); pickTier(0); }}>
                {layout.bays.map(b => <option value={b}>{layout.label(b)}</option>)}
              </select>
              <label class="muted" for="pickTier">Tier</label>
              <select id="pickTier" value={tier} onChange={e => pickTier(+(e.target as HTMLSelectElement).value)}>
                <option value={0}>?</option>
                {tree.tiers.map(t => <option value={t}>{pad2(t)}{isDeckTier(t) ? ' deck' : ''}</option>)}
              </select>
              <label class="muted" for="pickRow">Row</label>
              <select id="pickRow" value={row} disabled={!tier} onChange={e => pickRow(+(e.target as HTMLSelectElement).value)}>
                <option value={-1}>?</option>
                {rows.map(rw => <option value={rw}>{pad2(rw)}</option>)}
              </select>
            </div>
            {sizes.length > 1 && (
              <div class="seg">
                {sizes.map(s => <button class={pos === s.pos ? 'on' : ''} onClick={() => setPos(s.pos)}>{s.label}</button>)}
              </div>
            )}
            {!pos && <p class="muted small">Leave tier / row as "?" if you only know the bay.</p>}
            {pos && plan?.reefers.some(x => x.pos === pos && x.cont !== r.cont) && (
              <p class="muted small">Planned there: {plan.reefers.filter(x => x.pos === pos).map(x => x.cont).join(', ')}</p>
            )}
            <div class="row-inline">
              <button class="small-btn primary" onClick={confirmFound}>Confirm{pos ? ` ${pad2(+pos.slice(0, 2))} ${pos.slice(2, 4)} ${pos.slice(4, 6)}` : ` bay ${layout.label(bay)}`}</button>
              <button class="small-btn" onClick={() => setPicking(false)}>Cancel</button>
            </div>
          </div>
        )}

        <div class="tags">
          {TAGS.map(t => (
            <button class={`tag ${m?.tags.includes(t) ? 'on' : ''}`} onClick={() => toggleTag(t)}>{t}</button>
          ))}
        </div>
        <textarea
          placeholder="Note (e.g. alarm code, set point out of range, plug damaged...)"
          value={note}
          onInput={e => setNoteText((e.target as HTMLTextAreaElement).value)}
          onBlur={() => setNote(r.cont, note)}
          rows={3}
        />

        {history.length > 0 && (
          <div class="history">
            <h3>History</h3>
            {history.map(e => (
              <div class="small"><span class="muted">{fmtTime(e.t, e.tz)}</span> <b>{e.by}</b> {e.action}{e.detail ? `: ${e.detail}` : ''}</div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
