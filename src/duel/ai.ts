import {
  OcgLocation,
  OcgMessageType as M,
  OcgResponseType as R,
  SelectBattleCMDAction as B,
  SelectIdleCMDAction as I,
  type OcgMessage,
  type OcgResponse,
} from 'ocgcore-wasm';
import type { Card } from './cards';

/**
 * The greedy AI: at every choice it takes the move that looks strongest right now, with no lookahead. It uses each
 * effect at most once a turn (and each Special Summon twice), summons its biggest monster, sets its Spells and Traps,
 * attacks with everything, and fires its hand traps and other chainable effects at the first chance.
 */
export class GreedyAI {
  private used = new Map<string, number>();
  private turn = 0;

  constructor(
    private cards: Map<number, Card>,
    private me: 0 | 1,
  ) {}

  newTurn(turn: number) {
    this.turn = turn;
    this.used.clear();
  }

  private once(key: string, times = 1) {
    const n = (this.used.get(key) ?? 0) + 1;
    this.used.set(key, n);
    return n <= times;
  }

  private atk = (code: number) => this.cards.get(code)?.atk ?? 0;

  respond(msg: OcgMessage): OcgResponse | null {
    switch (msg.type) {
      case M.SELECT_IDLECMD: {
        const act = msg.activates.findIndex((a) => this.once(`a${a.code}:${a.location}:${a.sequence}:${a.description}`));
        if (act >= 0) return { type: R.SELECT_IDLECMD, action: I.SELECT_ACTIVATE, index: act };
        const ss = msg.special_summons.findIndex((c) => this.once(`s${c.code}:${c.location}:${c.sequence}`, 2));
        if (ss >= 0) return { type: R.SELECT_IDLECMD, action: I.SELECT_SPECIAL_SUMMON, index: ss };
        if (msg.summons.length) {
          const best = msg.summons.reduce((b, c, i) => (this.atk(c.code) > this.atk(msg.summons[b].code) ? i : b), 0);
          return { type: R.SELECT_IDLECMD, action: I.SELECT_SUMMON, index: best };
        }
        const set = msg.spell_sets.findIndex((c) => this.once(`t${c.code}:${c.sequence}`));
        if (set >= 0) return { type: R.SELECT_IDLECMD, action: I.SELECT_SPELL_SET, index: set };
        if (msg.to_bp && this.turn > 1 && this.once('bp')) return { type: R.SELECT_IDLECMD, action: I.TO_BP, index: null };
        return { type: R.SELECT_IDLECMD, action: I.TO_EP, index: null };
      }
      case M.SELECT_BATTLECMD: {
        if (msg.attacks.length) {
          const best = msg.attacks.reduce((b, c, i) => (this.atk(c.code) > this.atk(msg.attacks[b].code) ? i : b), 0);
          return { type: R.SELECT_BATTLECMD, action: B.SELECT_BATTLE, index: best };
        }
        return { type: R.SELECT_BATTLECMD, action: msg.to_m2 ? B.TO_M2 : B.TO_EP, index: null };
      }
      case M.SELECT_CHAIN:
        return { type: R.SELECT_CHAIN, index: msg.selects.length ? 0 : null };
      case M.SELECT_EFFECTYN:
      case M.SELECT_YESNO:
        return { type: msg.type === M.SELECT_EFFECTYN ? R.SELECT_EFFECTYN : R.SELECT_YESNO, yes: true };
      case M.SELECT_OPTION:
        return { type: R.SELECT_OPTION, index: 0 };
      case M.SELECT_CARD: {
        // Prefer the opponent's strongest cards (targets), then the rest in order.
        const order = msg.selects
          .map((c, i) => ({ i, score: (c.controller !== this.me ? 10000 : 0) + this.atk(c.code) }))
          .sort((a, b) => b.score - a.score)
          .map((x) => x.i);
        return { type: R.SELECT_CARD, indicies: order.slice(0, Math.max(1, msg.min)) };
      }
      case M.SELECT_TRIBUTE: {
        const weakest = msg.selects
          .map((c, i) => ({ i, a: this.atk(c.code) }))
          .sort((a, b) => a.a - b.a)
          .map((x) => x.i);
        return { type: R.SELECT_TRIBUTE, indicies: weakest.slice(0, Math.max(1, msg.min)) };
      }
      case M.SELECT_UNSELECT_CARD:
        return { type: R.SELECT_UNSELECT_CARD, index: msg.can_finish || msg.select_cards.length === 0 ? null : 0 };
      case M.SELECT_SUM:
        return { type: R.SELECT_SUM, indicies: sumPick(msg.selects, msg.selects_must, msg.amount) };
      case M.SELECT_PLACE:
      case M.SELECT_DISFIELD:
        return { type: msg.type === M.SELECT_PLACE ? R.SELECT_PLACE : R.SELECT_DISFIELD, places: freePlaces(msg.field_mask, msg.player, msg.count, msg.type === M.SELECT_DISFIELD) };
      case M.SELECT_POSITION: {
        const card = this.cards.get(msg.code);
        const prefer = card && card.def > card.atk && card.atk < 1500 ? [4, 1, 8, 2] : [1, 4, 2, 8];
        for (const p of prefer) if (msg.positions & p) return { type: R.SELECT_POSITION, position: p as 1 };
        return { type: R.SELECT_POSITION, position: 1 };
      }
      case M.SELECT_COUNTER:
        return { type: R.SELECT_COUNTER, counters: spread(msg.cards.map((c) => c.count), msg.count) };
      case M.SORT_CARD:
      case M.SORT_CHAIN:
        return { type: R.SORT_CARD, order: null };
      case M.ANNOUNCE_RACE:
        return { type: R.ANNOUNCE_RACE, races: [1n] };
      case M.ANNOUNCE_ATTRIB:
        return { type: R.ANNOUNCE_ATTRIB, attributes: [1] };
      case M.ANNOUNCE_CARD:
        return { type: R.ANNOUNCE_CARD, card: 14558127 };
      case M.ANNOUNCE_NUMBER:
        return { type: R.ANNOUNCE_NUMBER, value: 0 };
      case M.ROCK_PAPER_SCISSORS:
        return { type: R.ROCK_PAPER_SCISSORS, value: 1 };
      default:
        return null;
    }
  }
}

/** Indexes of `selects` whose amounts (low 16 bits, or the high 16 as an alternative) add up to `amount` with the must-picks. */
export function sumPick(selects: { amount: number }[], must: { amount: number }[], amount: number): number[] {
  const base = must.reduce((s, c) => s + (c.amount & 0xffff), 0);
  const n = Math.min(selects.length, 14);
  for (let mask = 1; mask < 1 << n; mask++) {
    const pick: number[] = [];
    let lo = base;
    for (let i = 0; i < n; i++)
      if (mask & (1 << i)) {
        pick.push(i);
        lo += selects[i].amount & 0xffff;
      }
    if (lo === amount) return pick;
  }
  return selects.map((_, i) => i);
}

/**
 * Free places from a field mask (a set bit means unavailable): own zones in the low 16 bits (Monster Zones 0–6, Spell &
 * Trap Zones 0–5 from bit 8), the opponent's in the high 16. Disabling picks the opponent's zones first.
 */
export function freePlaces(mask: number, player: number, count: number, opponentFirst: boolean) {
  const out: { player: number; location: OcgLocation; sequence: number }[] = [];
  const sides = opponentFirst ? [1, 0] : [0, 1];
  for (const side of sides)
    for (const [location, from, slots] of [
      [OcgLocation.MZONE, 0, 7],
      [OcgLocation.SZONE, 8, 6],
    ] as const)
      for (let seq = 0; seq < slots; seq++) {
        if (out.length >= Math.max(1, count)) return out;
        if (mask & (1 << (side * 16 + from + seq))) continue;
        out.push({ player: side === 0 ? player : 1 - player, location, sequence: seq });
      }
  return out.length ? out : [{ player, location: OcgLocation.MZONE, sequence: 0 }];
}

/** Takes `count` counters from the cards in order, as many from each as it has. */
function spread(have: number[], count: number): number[] {
  let left = count;
  return have.map((h) => {
    const take = Math.min(h, left);
    left -= take;
    return take;
  });
}
