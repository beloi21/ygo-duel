import type { OcgCardData } from 'ocgcore-wasm';

/** A card as packed by tools/build-data.mjs. */
export interface Card {
  code: number;
  alias: number;
  setcodes: number[];
  type: number;
  level: number;
  attribute: number;
  race: number;
  atk: number;
  def: number;
  lscale: number;
  rscale: number;
  linkMarker: number;
  /** 1 OCG, 2 TCG, 3 both. */
  ot: number;
  name: string;
  desc: string;
  /** Effect descriptions, as card scripts name them (aux.Stringid(code, n)). */
  strs: string[];
}

type Row = [number, number, number[], number, number, number, number, number, number, number, number, number, number, string, string, string[]];

export function parseCards(rows: Row[]): Map<number, Card> {
  const map = new Map<number, Card>();
  for (const r of rows)
    map.set(r[0], {
      code: r[0],
      alias: r[1],
      setcodes: r[2],
      type: r[3],
      level: r[4],
      attribute: r[5],
      race: r[6],
      atk: r[7],
      def: r[8],
      lscale: r[9],
      rscale: r[10],
      linkMarker: r[11],
      ot: r[12],
      name: r[13],
      desc: r[14],
      strs: r[15],
    });
  return map;
}

export function toCoreCard(c: Card): OcgCardData {
  return {
    code: c.code,
    alias: c.alias,
    setcodes: c.setcodes,
    type: c.type,
    level: c.level,
    attribute: c.attribute,
    race: BigInt(c.race),
    attack: c.atk,
    defense: c.def,
    lscale: c.lscale,
    rscale: c.rscale,
    link_marker: c.linkMarker,
  };
}

/** Card type bits, as the engine and the card database use them. */
export const TYPE = {
  MONSTER: 0x1,
  SPELL: 0x2,
  TRAP: 0x4,
  NORMAL: 0x10,
  EFFECT: 0x20,
  FUSION: 0x40,
  RITUAL: 0x80,
  SYNCHRO: 0x2000,
  TOKEN: 0x4000,
  XYZ: 0x800000,
  PENDULUM: 0x1000000,
  LINK: 0x4000000,
  FIELD: 0x80000,
  QUICKPLAY: 0x10000,
  CONTINUOUS: 0x20000,
  EQUIP: 0x40000,
  COUNTER: 0x100000,
} as const;

export const isExtraType = (type: number) => (type & (TYPE.FUSION | TYPE.SYNCHRO | TYPE.XYZ | TYPE.LINK)) !== 0;

/** The frame colour a card's type calls for, as a CSS class suffix. */
export function frameOf(type: number): string {
  if (type & TYPE.SPELL) return 'spell';
  if (type & TYPE.TRAP) return 'trap';
  if (type & TYPE.TOKEN) return 'token';
  if (type & TYPE.LINK) return 'link';
  if (type & TYPE.XYZ) return 'xyz';
  if (type & TYPE.SYNCHRO) return 'synchro';
  if (type & TYPE.FUSION) return 'fusion';
  if (type & TYPE.RITUAL) return 'ritual';
  if (type & TYPE.EFFECT) return 'effect';
  return 'normal';
}

/** An effect description from its id: aux.Stringid packs the card's code above bit 20 and the string index below. */
export function describe(cards: Map<number, Card>, desc: bigint | number): string {
  const d = BigInt(desc);
  const code = Number(d >> 20n);
  const index = Number(d & 0xfffffn);
  if (code === 0) return SYSTEM[index] ?? 'Use this effect';
  const card = cards.get(code);
  return card?.strs[index] || card?.name || 'Use this effect';
}

/** The few system strings prompts use most, from EDOPro's numbering. */
const SYSTEM: Record<number, string> = {
  30: 'Replay: attack again?',
  31: 'Attack directly?',
  80: 'Start Battle Phase?',
  81: 'Go to End Phase?',
  90: 'Conduct a Normal Summon without Tributing?',
  91: 'Use additional summon?',
  92: 'Tribute a monster your opponent controls?',
  93: 'Continue selecting materials?',
  94: 'Activate this card’s effect now?',
  96: 'Use the effect to avoid destruction?',
  97: 'Place it in the Spell & Trap Zone?',
  98: 'Tribute a monster your opponent controls?',
  221: 'Activate a trigger effect?',
  222: 'Activate an optional effect?',
  1150: 'Activate',
  1151: 'Normal Summon',
  1152: 'Special Summon',
  1153: 'Set',
  1160: 'Activate as a Pendulum Scale',
};
