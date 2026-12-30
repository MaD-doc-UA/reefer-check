// Bay grid of the ship in the open plan: taken from the workbook's plug positions, never from fixed lists, so another
// ship's bays, rows and tiers are drawn as they are. Reefer positions are added too: nothing may stay undrawn, and a
// plan without the positions sheet still gets the grid of the places where its reefers stand.
import { isDeckTier, pad2, parsePos, plugBayOf, type Plan } from './model';

export interface Layout {
  /** bay groups (plug bays), ascending */
  bays: number[];
  /** left to right: even rows from the outside in, 00, odd rows */
  rows: number[];
  /** top to bottom */
  deckTiers: number[];
  holdTiers: number[];
  has: (bay: number) => { deck: boolean; hold: boolean; odd: boolean };
  /** "10.11" as the workbook's bay sheet, "58" when the ship has no bay 59 */
  label: (bay: number) => string;
}

function build(plan: Plan | null): Layout {
  const bays = new Set<number>(), rows = new Set<number>(), tiers = new Set<number>();
  const deck = new Set<number>(), hold = new Set<number>(), odd = new Set<number>(), aft = new Set<number>();
  const add = (pos: string, plugBay?: number) => {
    const { bay, row, tier } = parsePos(pos);
    const g = plugBay ?? plugBayOf(bay);
    if (!bay || !g) return;
    bays.add(g);
    rows.add(row);
    tiers.add(tier);
    (isDeckTier(tier) ? deck : hold).add(g);
    if (bay % 2 === 1) odd.add(g);
    if (bay === g + 1) aft.add(g);
  };
  for (const p of plan?.slots ?? []) add(p);
  for (const r of plan?.reefers ?? []) {
    add(r.pos, r.plugBay);
    if (r.arrPos) add(r.arrPos);
  }
  const all = [...rows];
  const ts = [...tiers].sort((a, b) => b - a);
  return {
    bays: [...bays].sort((a, b) => a - b),
    rows: [
      ...all.filter(r => r > 0 && r % 2 === 0).sort((a, b) => b - a),
      ...all.filter(r => r === 0),
      ...all.filter(r => r % 2 === 1).sort((a, b) => a - b),
    ],
    deckTiers: ts.filter(isDeckTier),
    holdTiers: ts.filter(t => !isDeckTier(t)),
    has: b => ({ deck: deck.has(b), hold: hold.has(b), odd: odd.has(b) }),
    label: b => (aft.has(b) ? `${pad2(b)}.${pad2(b + 1)}` : pad2(b)),
  };
}

const cache = new WeakMap<Plan, Layout>();

export function layoutOf(plan: Plan | null | undefined): Layout {
  if (!plan) return build(null);
  let l = cache.get(plan);
  if (!l) { l = build(plan); cache.set(plan, l); }
  return l;
}
