import type { OcgMessage, OcgResponse } from 'ocgcore-wasm';

/** One card on the board, as the page draws it. `code` is 0 for a card the human player can't see. */
export interface BoardCard {
  code: number;
  position: number;
  atk?: number;
  def?: number;
  overlays?: number;
}

export interface Side {
  lp: number;
  hand: BoardCard[];
  /** 7 slots: 0–4 Main Monster Zones, 5–6 Extra Monster Zones (shared, shown on both sides). */
  monsters: (BoardCard | null)[];
  /** 6 slots: 0–4 Spell & Trap Zones, 5 Field Zone. */
  spells: (BoardCard | null)[];
  gy: BoardCard[];
  banished: BoardCard[];
  extra: BoardCard[];
  deck: number;
}

export interface Board {
  /** Index 0 is the human player, 1 the AI, whichever goes first. */
  sides: [Side, Side];
  turn: number;
  /** Whose turn it is: 0 human, 1 AI. */
  turnPlayer: 0 | 1;
  phase: number;
}

export interface Deck {
  main: number[];
  extra: number[];
}

/** A place on the board, from the human's side of the table: side 0 is the human's, 1 the AI's. */
export interface Spot {
  side: 0 | 1;
  location: number;
  sequence: number;
}

/** One line of the duel log, with whose action it was and what kind, for its colour. */
export interface LogLine {
  text: string;
  who: 'you' | 'ai' | 'duel';
  kind: 'turn' | 'phase' | 'chain' | 'resolve' | 'negate' | 'summon' | 'move' | 'battle' | 'lp' | 'info';
}

/** Things that happened, for the page to show as they happen (banners, chain links, damage). */
export type DuelEvent =
  | { t: 'turn'; mine: boolean; n: number }
  | { t: 'phase'; phase: number }
  | { t: 'chain'; link: number; code: number; mine: boolean; at: Spot; text: string }
  | { t: 'solving'; link: number }
  | { t: 'negated'; link: number }
  | { t: 'chainEnd' }
  | { t: 'lp'; mine: boolean; amount: number }
  | { t: 'attack'; from: Spot; to: Spot | null };

/**
 * When to stop and ask the human whether to chain, as in Master Duel: Auto asks when the AI has just done something the
 * human can respond to; On asks at every chance; Off never asks about hand traps or set cards. The human's own trigger
 * effects (cards on the field, in the GY or banished) and forced choices are always asked about.
 */
export type ChainMode = 'auto' | 'on' | 'off';
/** How long the AI's moves stay on screen before the next one. */
export type Speed = 'normal' | 'fast' | 'instant';

export type ToWorker =
  | { kind: 'start'; base: string; human: Deck; ai: Deck; humanFirst: boolean; chain: ChainMode; speed: Speed }
  | { kind: 'settings'; chain: ChainMode; speed: Speed }
  | { kind: 'answer'; response: OcgResponse }
  | { kind: 'surrender' }
  /** The page has heard nothing for a while (or was just shown again): send the open question again. */
  | { kind: 'nudge' };

export type FromWorker =
  | { kind: 'loading'; what: string }
  /** The AI is still thinking: sent about once a second, so the page knows the engine hasn't stopped. */
  | { kind: 'alive' }
  | { kind: 'update'; board: Board; log: LogLine[]; events: DuelEvent[] }
  /** A choice for the human player. Card fields in it use the engine's player numbers; `me` says which is the human's. */
  | { kind: 'prompt'; msg: OcgMessage; me: 0 | 1; retry: boolean }
  | { kind: 'end'; winner: 'you' | 'ai' | 'draw'; reason: string }
  | { kind: 'error'; message: string };
