import {
  OcgLocation,
  OcgMessageType as M,
  OcgResponseType as R,
  SelectBattleCMDAction as B,
  SelectIdleCMDAction as I,
  type OcgMessage,
  type OcgResponse,
} from 'ocgcore-wasm';
import { freePlaces, sumPick } from './ai';
import { TYPE, type Card } from './cards';

/** A monster on the field as the AI sees it: current ATK/DEF and position (face-down monsters have unknown stats). */
export interface Mon {
  code: number;
  atk: number;
  def: number;
  position: number;
  sequence: number;
}

/** What the AI knows when it chooses: the board, both Life Points, why the engine is asking, and the chain so far. */
export interface AIContext {
  mine: Mon[];
  theirs: Mon[];
  /** Face-down and face-up cards in the opponent's Spell & Trap Zones. */
  theirBackrow: number;
  lp: [number, number];
  /** The engine's "select a card to …" hint for this choice (HINTMSG_* number), if any. */
  hint: number | null;
  /** Controllers of the chain links so far, oldest first. */
  chain: number[];
  myTurn: boolean;
}

/** The engine's reasons for asking the AI to pick cards (HINTMSG_* in the card scripts' constant.lua). */
const HINT = {
  RELEASE: 500,
  DISCARD: 501,
  DESTROY: 502,
  REMOVE: 503,
  TOGRAVE: 504,
  RTOHAND: 505,
  ATOHAND: 506,
  TODECK: 507,
  SPSUMMON: 509,
  SET: 510,
  FMATERIAL: 511,
  SMATERIAL: 512,
  XMATERIAL: 513,
  FACEUP: 514,
  EQUIP: 518,
  REMOVEXYZ: 519,
  CONTROL: 520,
  TOFIELD: 527,
  POSCHANGE: 528,
  SELF: 529,
  OPPO: 530,
  DEATTACHFROM: 532,
  LMATERIAL: 533,
  ATTACKTARGET: 549,
  TARGET: 551,
  NEGATE: 575,
} as const;
/** Picks that hurt the cards picked: aim them at the opponent's best cards. */
const HARMFUL = new Set<number>([HINT.DESTROY, HINT.REMOVE, HINT.RTOHAND, HINT.TODECK, HINT.CONTROL, HINT.POSCHANGE, HINT.OPPO, HINT.NEGATE, HINT.TARGET, HINT.ATTACKTARGET]);
/** Picks paid by the AI's own cards: give up the least useful ones. */
const COSTLY = new Set<number>([HINT.RELEASE, HINT.DISCARD, HINT.FMATERIAL, HINT.SMATERIAL, HINT.XMATERIAL, HINT.LMATERIAL, HINT.REMOVEXYZ, HINT.DEATTACHFROM]);

const FACEDOWN = 0xa;
const DEFENSE = 0xc;

/**
 * A smarter greedy AI: still no lookahead, but every choice looks at the board and at why the engine is asking.
 * It keeps hand traps for the opponent's plays instead of firing them at its own, attacks only when the attack wins or
 * goes direct, aims removal at the opponent's best cards and pays costs with its weakest, searches and summons its
 * most useful cards, keeps combos going (an effect can be used again while the card allows it), and picks Attack or
 * Defense against what the opponent has.
 */
export class SmartAI {
  private used = new Map<string, number>();
  private actions = 0;
  private turn = 0;
  private target: { sequence: number } | null = null;

  constructor(
    private cards: Map<number, Card>,
    private me: 0 | 1,
  ) {}

  newTurn(turn: number) {
    this.turn = turn;
    this.used.clear();
    this.actions = 0;
  }

  /** A copy with the same memory of this turn, for trying moves ahead without changing this one. */
  clone(): SmartAI {
    const c = new SmartAI(this.cards, this.me);
    c.used = new Map(this.used);
    c.actions = this.actions;
    c.turn = this.turn;
    c.target = this.target ? { ...this.target } : null;
    return c;
  }

  private card = (code: number) => this.cards.get(code);
  private text = (code: number) => this.card(code)?.desc ?? '';

  private times(key: string, limit: number) {
    const n = (this.used.get(key) ?? 0) + 1;
    if (n > limit) return false;
    this.used.set(key, n);
    return true;
  }

  /** Disrupts the opponent: negates, destroys, banishes or bounces. Saved for the opponent's plays. */
  private disrupts(code: number) {
    return /negate|destroy (?:it|that|1|up to|all)|banish (?:it|that|1)|return (?:it|that|1) to the hand|shuffle (?:it|that) into the Deck/i.test(this.text(code));
  }

  /** Can be used from the hand during the opponent's turn (a hand trap). */
  private handTrap(code: number) {
    return /Quick Effect\)?: You can (?:discard|send) this card/i.test(this.text(code)) || /during either player's turn.*(?:discard|send) this card from your hand/i.test(this.text(code));
  }

  /** How much a card is worth keeping or getting: searchers and summoners first, then raw ATK. */
  private value(code: number): number {
    const c = this.card(code);
    if (!c) return 0;
    const t = c.desc;
    let v = c.type & TYPE.MONSTER ? Math.max(0, c.atk) / 2 : 900;
    if (/add [^.]{0,80}from your (?:Main )?Deck to your hand/i.test(t)) v += 2000;
    if (/Special Summon/i.test(t)) v += 800;
    if (/draw/i.test(t)) v += 600;
    if (this.handTrap(code) || this.disrupts(code)) v += 1200;
    if (c.type & TYPE.MONSTER && !(c.type & TYPE.EFFECT)) v -= 300;
    return v;
  }

  /** The highest ATK the opponent shows (a face-down monster counts as 1500). */
  private theirBest(ctx: AIContext) {
    return ctx.theirs.reduce((m, x) => Math.max(m, x.position & FACEDOWN ? 1500 : x.atk), 0);
  }

  respond(msg: OcgMessage, ctx: AIContext): OcgResponse | null {
    switch (msg.type) {
      case M.SELECT_IDLECMD:
        return this.idle(msg, ctx);
      case M.SELECT_BATTLECMD:
        return this.battle(msg, ctx);
      case M.SELECT_CHAIN:
        return this.chain(msg, ctx);
      case M.SELECT_EFFECTYN:
        return { type: R.SELECT_EFFECTYN, yes: true };
      case M.SELECT_YESNO:
        return { type: R.SELECT_YESNO, yes: true };
      case M.SELECT_OPTION:
        return { type: R.SELECT_OPTION, index: 0 };
      case M.SELECT_CARD:
        return { type: R.SELECT_CARD, indicies: this.pick(msg.selects, msg.min, msg.max, ctx) };
      case M.SELECT_TRIBUTE:
        return { type: R.SELECT_TRIBUTE, indicies: this.cheapest(msg.selects, Math.max(1, msg.min)) };
      case M.SELECT_UNSELECT_CARD: {
        if (msg.can_finish || msg.select_cards.length === 0) return { type: R.SELECT_UNSELECT_CARD, index: null };
        return { type: R.SELECT_UNSELECT_CARD, index: this.pick(msg.select_cards, 1, 1, ctx)[0] ?? 0 };
      }
      case M.SELECT_SUM:
        return { type: R.SELECT_SUM, indicies: sumPick(msg.selects, msg.selects_must, msg.amount) };
      case M.SELECT_PLACE:
      case M.SELECT_DISFIELD:
        return { type: msg.type === M.SELECT_PLACE ? R.SELECT_PLACE : R.SELECT_DISFIELD, places: freePlaces(msg.field_mask, msg.player, msg.count, msg.type === M.SELECT_DISFIELD) };
      case M.SELECT_POSITION: {
        const c = this.card(msg.code);
        const best = this.theirBest(ctx);
        const attack = !c || c.atk >= best || ctx.theirs.length === 0 || c.atk >= c.def;
        for (const p of attack ? [1, 4, 2, 8] : [4, 8, 1, 2]) if (msg.positions & p) return { type: R.SELECT_POSITION, position: p as 1 };
        return { type: R.SELECT_POSITION, position: 1 };
      }
      case M.SELECT_COUNTER: {
        let left = msg.count;
        return { type: R.SELECT_COUNTER, counters: msg.cards.map((c) => { const take = Math.min(c.count, left); left -= take; return take; }) };
      }
      case M.SORT_CARD:
      case M.SORT_CHAIN:
        return { type: R.SORT_CARD, order: null };
      case M.ANNOUNCE_RACE: {
        const avail = BigInt(msg.available);
        let pick = 1n;
        while (pick && !(avail & pick)) pick <<= 1n;
        return { type: R.ANNOUNCE_RACE, races: [(pick || 1n) as never] };
      }
      case M.ANNOUNCE_ATTRIB: {
        let pick = 1;
        while (pick < 128 && !(msg.available & pick)) pick <<= 1;
        return { type: R.ANNOUNCE_ATTRIB, attributes: [pick as never] };
      }
      case M.ANNOUNCE_CARD:
        return { type: R.ANNOUNCE_CARD, card: 14558127 };
      case M.ANNOUNCE_NUMBER:
        return { type: R.ANNOUNCE_NUMBER, value: msg.options.length - 1 };
      case M.ROCK_PAPER_SCISSORS:
        return { type: R.ROCK_PAPER_SCISSORS, value: 1 };
      default:
        return null;
    }
  }

  private idle(msg: Extract<OcgMessage, { type: M.SELECT_IDLECMD }>, ctx: AIContext): OcgResponse {
    const go = (action: I, index: number | null): OcgResponse => ({ type: R.SELECT_IDLECMD, action, index });
    if (++this.actions > 120) return go(msg.to_ep ? I.TO_EP : I.TO_BP, null);
    const theirBest = this.theirBest(ctx);

    // Effects first: searchers, summoners and draws, then the rest. Hand traps wait for the opponent's turn, and
    // removal waits until the opponent has something to remove.
    const acts = msg.activates
      .map((a, index) => {
        const c = this.card(a.code);
        const t = this.text(a.code);
        let score = 100;
        if (/add [^.]{0,80}from your (?:Main )?Deck/i.test(t)) score += 60;
        if (/Special Summon/i.test(t)) score += 40;
        if (/draw/i.test(t)) score += 30;
        if (c && c.type & TYPE.FIELD) score += 50;
        if (a.location === OcgLocation.HAND && this.handTrap(a.code)) score = -1;
        if (this.disrupts(a.code) && ctx.theirs.length === 0 && ctx.theirBackrow === 0) score = -1;
        return { index, score, key: `a${a.code}:${a.location}:${a.sequence}:${a.description}` };
      })
      .filter((a) => a.score > 0)
      .sort((x, y) => y.score - x.score);
    // A monster whose summon starts something (a search, a summon) goes first, ahead of anything but searches.
    const starter = msg.summons.findIndex((c) => /(?:If|When) this card is (?:Normal|Normal or Special) Summoned[^.]*: You can (?:add|Special Summon|send)/i.test(this.text(c.code)));
    if (starter >= 0 && !(acts[0] && acts[0].score >= 160)) return go(I.SELECT_SUMMON, starter);
    for (const a of acts) if (this.times(a.key, 3)) return go(I.SELECT_ACTIVATE, a.index);

    const ss = msg.special_summons
      .map((c, index) => ({ index, score: this.value(c.code), key: `s${c.code}:${c.location}:${c.sequence}` }))
      .sort((x, y) => y.score - x.score);
    for (const s of ss) if (this.times(s.key, 2)) return go(I.SELECT_SPECIAL_SUMMON, s.index);

    if (msg.summons.length) {
      const scored = msg.summons
        .map((c, index) => {
          const t = this.text(c.code);
          const onSummon = /(?:If|When) this card is (?:Normal|Normal or Special) Summoned/i.test(t);
          return { index, c, score: (onSummon ? 2000 : 0) + this.value(c.code) };
        })
        .sort((x, y) => y.score - x.score);
      const best = scored[0];
      const card = this.card(best.c.code);
      const weak = card && card.atk < theirBest && !/(?:If|When) this card is (?:Normal|Normal or Special) Summoned/i.test(this.text(best.c.code));
      const set = msg.monster_sets.findIndex((s) => s.code === best.c.code && s.sequence === best.c.sequence);
      if (weak && set >= 0) return go(I.SELECT_MONSTER_SET, set);
      return go(I.SELECT_SUMMON, best.index);
    }

    // Set Traps and Quick-Play Spells for the opponent's turn; a Normal Spell set face-down does nothing.
    const sets = msg.spell_sets.findIndex((c) => {
      const t = this.card(c.code)?.type ?? 0;
      return (t & TYPE.TRAP || t & TYPE.QUICKPLAY) && this.times(`t${c.code}:${c.sequence}`, 1);
    });
    if (sets >= 0) return go(I.SELECT_SPELL_SET, sets);

    // Flip a Defense Position monster to Attack when it now beats what the opponent shows.
    const flip = msg.pos_changes.findIndex((c) => {
      const m = ctx.mine.find((x) => x.sequence === c.sequence && x.code === c.code);
      return m && m.position & DEFENSE && !(m.position & FACEDOWN) && m.atk > theirBest && this.times(`p${c.code}:${c.sequence}`, 1);
    });
    if (flip >= 0) return go(I.SELECT_POS_CHANGE, flip);

    const canHit = ctx.mine.some((m) => !(m.position & DEFENSE) && m.atk > 0 && (ctx.theirs.length === 0 || this.bestTarget(m.atk, ctx) !== null));
    if (msg.to_bp && this.turn > 1 && canHit && this.times('bp', 1)) return go(I.TO_BP, null);
    return go(msg.to_ep ? I.TO_EP : I.TO_BP, null);
  }

  /** The opponent's monster an attacker with this ATK destroys for the most value, or null if none. */
  private bestTarget(atk: number, ctx: AIContext): Mon | null {
    let best: Mon | null = null;
    let score = 0;
    for (const t of ctx.theirs) {
      const hidden = (t.position & FACEDOWN) !== 0;
      const stat = hidden ? 1500 : t.position & DEFENSE ? t.def : t.atk;
      if (atk <= stat) continue;
      const s = (hidden ? 1200 : t.atk) + (t.position & DEFENSE ? 0 : atk - stat);
      if (s > score) {
        score = s;
        best = t;
      }
    }
    return best;
  }

  private battle(msg: Extract<OcgMessage, { type: M.SELECT_BATTLECMD }>, ctx: AIContext): OcgResponse {
    let choice: { index: number; score: number; target: Mon | null } | null = null;
    msg.attacks.forEach((a, index) => {
      const me = ctx.mine.find((m) => m.sequence === a.sequence && m.code === a.code);
      const atk = me?.atk ?? this.card(a.code)?.atk ?? 0;
      const target = this.bestTarget(atk, ctx);
      const direct = a.can_direct && ctx.theirs.length === 0 ? atk + 1000 : a.can_direct ? atk : 0;
      const score = Math.max(direct, target ? 500 + target.atk : 0);
      if (score > 0 && (!choice || score > choice.score)) choice = { index, score, target: direct >= (target ? 500 + target.atk : 0) && a.can_direct ? null : target };
    });
    if (choice) {
      const c = choice as { index: number; target: Mon | null };
      this.target = c.target ? { sequence: c.target.sequence } : null;
      return { type: R.SELECT_BATTLECMD, action: B.SELECT_BATTLE, index: c.index };
    }
    return { type: R.SELECT_BATTLECMD, action: msg.to_m2 ? B.TO_M2 : B.TO_EP, index: null };
  }

  private chain(msg: Extract<OcgMessage, { type: M.SELECT_CHAIN }>, ctx: AIContext): OcgResponse {
    if (msg.selects.length === 0) return { type: R.SELECT_CHAIN, index: null };
    const theirLink = ctx.chain.length > 0 && ctx.chain[ctx.chain.length - 1] !== this.me;
    const scored = msg.selects
      .map((c, index) => {
        const disrupt = this.disrupts(c.code) || this.handTrap(c.code);
        // Answer the opponent's link or turn with disruption; on its own chain, only its own follow-ups (no negating itself).
        let score = 0;
        if (disrupt && (theirLink || (!ctx.myTurn && ctx.chain.length === 0 && ctx.theirs.length > 0))) score = 100 + this.value(c.code) / 100;
        else if (!disrupt && (!theirLink || c.location !== OcgLocation.HAND)) score = 50;
        return { index, score };
      })
      .filter((x) => x.score > 0)
      .sort((x, y) => y.score - x.score);
    if (scored.length) return { type: R.SELECT_CHAIN, index: scored[0].index };
    return { type: R.SELECT_CHAIN, index: msg.forced ? 0 : null };
  }

  /** Indexes of the cards to pick, by why the engine asks: hurt the opponent's best, pay with the AI's weakest, take its best. */
  private pick(selects: { code: number; controller: number; location: number; sequence: number }[], min: number, max: number, ctx: AIContext): number[] {
    const hint = ctx.hint ?? 0;
    const need = Math.max(1, min);
    if (hint === HINT.ATTACKTARGET && this.target) {
      const i = selects.findIndex((s) => s.controller !== this.me && s.location === OcgLocation.MZONE && s.sequence === this.target!.sequence);
      this.target = null;
      if (i >= 0) return [i];
    }
    const theirs = selects.map((s, i) => ({ s, i })).filter((x) => x.s.controller !== this.me);
    const harmful = HARMFUL.has(hint) || (!COSTLY.has(hint) && hint !== HINT.ATOHAND && hint !== HINT.SPSUMMON && theirs.length > 0 && hint !== HINT.SELF);
    const worth = (s: { code: number; controller: number; location: number; sequence: number }) => {
      if (s.controller !== this.me && s.location === OcgLocation.MZONE) {
        const m = ctx.theirs.find((x) => x.sequence === s.sequence);
        return m ? (m.position & FACEDOWN ? 1500 : m.atk) + 2000 : 2000;
      }
      if (s.controller !== this.me) return 1800 + this.value(s.code) / 10;
      return this.value(s.code);
    };
    if (harmful) {
      const order = selects
        .map((s, i) => ({ i, v: (s.controller !== this.me ? 10000 : -10000) + worth(s) }))
        .sort((a, b) => b.v - a.v)
        .map((x) => x.i);
      // Removal: take as many of the opponent's cards as allowed, but never more of the AI's own than needed.
      const take = Math.min(max, Math.max(need, theirs.length));
      return order.slice(0, take);
    }
    if (COSTLY.has(hint) || (hint === HINT.TOGRAVE && selects.every((s) => s.location !== OcgLocation.DECK))) return this.cheapest(selects, need);
    // Something good for the AI (search, summon, send from Deck to GY): its most useful cards; from the Deck to the
    // GY, prefer cards with an effect there.
    return selects
      .map((s, i) => ({ i, v: worth(s) + (hint === HINT.TOGRAVE && /in your GY|from your GY|sent to the GY/i.test(this.text(s.code)) ? 3000 : 0) }))
      .sort((a, b) => b.v - a.v)
      .map((x) => x.i)
      .slice(0, need);
  }

  private cheapest(selects: { code: number }[], n: number): number[] {
    return selects
      .map((s, i) => ({ i, v: this.value(s.code) }))
      .sort((a, b) => a.v - b.v)
      .map((x) => x.i)
      .slice(0, n);
  }
}
