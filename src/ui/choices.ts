import {
  OcgLocation,
  OcgMessageType as M,
  OcgResponseType as R,
  SelectBattleCMDAction as B,
  SelectIdleCMDAction as I,
  type OcgMessage,
  type OcgResponse,
} from 'ocgcore-wasm';
import { describe, type Card } from '../duel/cards';

/** One button the human can press: a move tied to a card (`at`), or a general one like End Turn. */
export interface Action {
  label: string;
  response: OcgResponse;
  /** The card it belongs to, as "controller:location:sequence" in engine numbers. */
  at?: string;
  code?: number;
}

export const keyOf = (c: { controller: number; location: number; sequence: number }) => `${c.controller}:${c.location}:${c.sequence}`;

const WHERE: Record<number, string> = {
  [OcgLocation.HAND]: 'hand',
  [OcgLocation.MZONE]: 'field',
  [OcgLocation.SZONE]: 'field',
  [OcgLocation.GRAVE]: 'GY',
  [OcgLocation.REMOVED]: 'banished',
  [OcgLocation.EXTRA]: 'Extra Deck',
  [OcgLocation.DECK]: 'Deck',
};
export const whereOf = (location: number) => WHERE[location & 0x7f] ?? (location & OcgLocation.OVERLAY ? 'material' : '');

const POSITIONS: [number, string][] = [
  [1, 'Face-up Attack'],
  [4, 'Face-up Defense'],
  [2, 'Face-down Attack'],
  [8, 'Face-down Defense'],
];

/** The buttons for a choice that is made with one press; empty for choices that pick cards (see `pickSpec`). */
export function actionsFor(msg: OcgMessage, cards: Map<number, Card>): Action[] {
  const name = (code: number) => cards.get(code)?.name ?? `Card ${code}`;
  const act = (d: bigint) => describe(cards, d);
  switch (msg.type) {
    case M.SELECT_IDLECMD:
      return [
        ...msg.activates.map((c, index) => ({ label: `Activate: ${act(c.description)}`, at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_ACTIVATE, index } as OcgResponse })),
        ...msg.summons.map((c, index) => ({ label: 'Normal Summon', at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_SUMMON, index } as OcgResponse })),
        ...msg.special_summons.map((c, index) => ({ label: 'Special Summon', at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_SPECIAL_SUMMON, index } as OcgResponse })),
        ...msg.monster_sets.map((c, index) => ({ label: 'Set', at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_MONSTER_SET, index } as OcgResponse })),
        ...msg.spell_sets.map((c, index) => ({ label: 'Set', at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_SPELL_SET, index } as OcgResponse })),
        ...msg.pos_changes.map((c, index) => ({ label: 'Change position', at: keyOf(c), code: c.code, response: { type: R.SELECT_IDLECMD, action: I.SELECT_POS_CHANGE, index } as OcgResponse })),
        ...(msg.to_bp ? [{ label: 'Battle Phase', response: { type: R.SELECT_IDLECMD, action: I.TO_BP, index: null } as OcgResponse }] : []),
        ...(msg.to_ep ? [{ label: 'End Turn', response: { type: R.SELECT_IDLECMD, action: I.TO_EP, index: null } as OcgResponse }] : []),
      ];
    case M.SELECT_BATTLECMD:
      return [
        ...msg.attacks.map((c, index) => ({ label: c.can_direct ? 'Attack (can attack directly)' : 'Attack', at: keyOf(c), code: c.code, response: { type: R.SELECT_BATTLECMD, action: B.SELECT_BATTLE, index } as OcgResponse })),
        ...msg.chains.map((c, index) => ({ label: `Activate: ${act(c.description)}`, at: keyOf(c), code: c.code, response: { type: R.SELECT_BATTLECMD, action: B.SELECT_CHAIN, index } as OcgResponse })),
        ...(msg.to_m2 ? [{ label: 'Main Phase 2', response: { type: R.SELECT_BATTLECMD, action: B.TO_M2, index: null } as OcgResponse }] : []),
        ...(msg.to_ep ? [{ label: 'End Turn', response: { type: R.SELECT_BATTLECMD, action: B.TO_EP, index: null } as OcgResponse }] : []),
      ];
    case M.SELECT_CHAIN:
      return [
        ...msg.selects.map((c, index) => ({ label: `${name(c.code)}: ${act(c.description)}`, at: keyOf(c), code: c.code, response: { type: R.SELECT_CHAIN, index } as OcgResponse })),
        ...(msg.forced ? [] : [{ label: 'Don’t chain', response: { type: R.SELECT_CHAIN, index: null } as OcgResponse }]),
      ];
    case M.SELECT_EFFECTYN:
      return [
        { label: 'Yes', code: msg.code, response: { type: R.SELECT_EFFECTYN, yes: true } },
        { label: 'No', response: { type: R.SELECT_EFFECTYN, yes: false } },
      ];
    case M.SELECT_YESNO:
      return [
        { label: 'Yes', response: { type: R.SELECT_YESNO, yes: true } },
        { label: 'No', response: { type: R.SELECT_YESNO, yes: false } },
      ];
    case M.SELECT_OPTION:
      return msg.options.map((o, index) => ({ label: act(o), response: { type: R.SELECT_OPTION, index } }));
    case M.SELECT_POSITION:
      return POSITIONS.filter(([p]) => msg.positions & p).map(([p, label]) => ({ label, code: msg.code, response: { type: R.SELECT_POSITION, position: p as 1 } }));
    case M.ANNOUNCE_NUMBER:
      return msg.options.map((o, index) => ({ label: String(o), response: { type: R.ANNOUNCE_NUMBER, value: index } }));
    case M.ROCK_PAPER_SCISSORS:
      return (['Scissors', 'Rock', 'Paper'] as const).map((label, i) => ({ label, response: { type: R.ROCK_PAPER_SCISSORS, value: (i + 1) as 1 } }));
    default:
      return [];
  }
}

/** What a choice asks for, as the heading of the choice panel. */
export function promptTitle(msg: OcgMessage, cards: Map<number, Card>): string {
  const name = (code: number) => cards.get(code)?.name ?? `Card ${code}`;
  switch (msg.type) {
    case M.SELECT_IDLECMD:
      return 'Your move: tap a lit card, or choose below';
    case M.SELECT_BATTLECMD:
      return 'Battle Phase: tap a lit monster to attack';
    case M.SELECT_CHAIN:
      return msg.forced ? 'Choose an effect to resolve' : 'Chain an effect?';
    case M.SELECT_EFFECTYN:
      return `Use the effect of ${name(msg.code)}? ${describe(cards, msg.description)}`;
    case M.SELECT_YESNO:
      return describe(cards, msg.description);
    case M.SELECT_OPTION:
      return 'Choose one';
    case M.SELECT_POSITION:
      return `Position for ${name(msg.code)}`;
    case M.SELECT_CARD:
    case M.SELECT_TRIBUTE:
      return msg.min === msg.max ? `Choose ${msg.min} card${msg.min > 1 ? 's' : ''}` : `Choose ${msg.min} to ${msg.max} cards`;
    case M.SELECT_UNSELECT_CARD:
      return `Choose cards (${msg.min} to ${msg.max})`;
    case M.SELECT_SUM:
      return `Choose cards that add up to ${msg.amount}`;
    case M.ANNOUNCE_CARD:
      return 'Declare a card name';
    case M.ANNOUNCE_ATTRIB:
      return `Declare ${msg.count} Attribute${msg.count > 1 ? 's' : ''}`;
    case M.ANNOUNCE_RACE:
      return `Declare ${msg.count} Type${msg.count > 1 ? 's' : ''}`;
    case M.ANNOUNCE_NUMBER:
      return 'Declare a number';
    case M.SELECT_PLACE:
      return 'Choose a zone for the card';
    case M.SELECT_DISFIELD:
      return 'Choose a zone';
    default:
      return 'Choose';
  }
}
