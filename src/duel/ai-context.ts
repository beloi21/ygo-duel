import { OcgLocation, OcgQueryFlags, type OcgCoreSync, type OcgDuelHandle, type OcgQueryFlags as QueryFlags } from 'ocgcore-wasm';
import type { AIContext, Mon } from './smart-ai';

const FLAGS = (OcgQueryFlags.CODE | OcgQueryFlags.POSITION | OcgQueryFlags.ATTACK | OcgQueryFlags.DEFENSE) as QueryFlags;
const FACEDOWN = 0xa;

/** The board as the AI player sees it: its monsters, the opponent's (face-down ones without stats), and the backrow. */
export function aiContext(
  lib: OcgCoreSync,
  handle: OcgDuelHandle,
  ai: 0 | 1,
  state: { hint: number | null; chain: number[]; turnPlayer: number; lp: [number, number] },
): AIContext {
  const monsters = (p: 0 | 1): Mon[] =>
    lib.duelQueryLocation(handle, { flags: FLAGS, controller: p, location: OcgLocation.MZONE }).flatMap((c, sequence): Mon[] =>
      c?.code
        ? [
            {
              code: p !== ai && (c.position ?? 0) & FACEDOWN ? 0 : c.code,
              atk: c.attack ?? 0,
              def: c.defense ?? 0,
              position: Number(c.position ?? 1),
              sequence,
            },
          ]
        : [],
    );
  const them = (1 - ai) as 0 | 1;
  return {
    mine: monsters(ai),
    theirs: monsters(them),
    theirBackrow: lib.duelQueryLocation(handle, { flags: FLAGS, controller: them, location: OcgLocation.SZONE }).filter((c) => c?.code).length,
    lp: [state.lp[ai], state.lp[them]],
    hint: state.hint,
    chain: state.chain,
    myTurn: state.turnPlayer === ai,
  };
}
