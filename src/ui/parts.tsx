import { OcgMessageType as M, OcgResponseType as R, type OcgMessage, type OcgResponse } from 'ocgcore-wasm';
import { X } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { TYPE, type Card } from '../duel/cards';
import type { BoardCard } from '../duel/protocol';
import { whereOf, type Action } from './choices';
import { CardView, typeLine } from './CardView';

/** Pieces of the duel screen: dialogs, card details, and the pickers for choices made from a list. */
type Cards = Map<number, Card>;

export function Overlay({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}>
      <div className="dialog" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close" autoFocus>
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

export function Details({ card }: { card: Card }) {
  return (
    <div className="details">
      <CardView code={card.code} card={card} />
      <div>
        <p className="muted small">{typeLine(card)}</p>
        {card.type & TYPE.MONSTER ? (
          <p className="small tabular">{card.type & TYPE.LINK ? `ATK ${card.atk} · LINK-${card.level}` : `ATK ${card.atk} · DEF ${card.def}`}</p>
        ) : null}
        <p className="details-text">{card.desc}</p>
      </div>
    </div>
  );
}

/** Picks one or more cards for SELECT_CARD, SELECT_TRIBUTE and SELECT_SUM, then sends the answer. */
export function CardPicker({ msg, cards, me, onAnswer }: { msg: OcgMessage; cards: Cards; me: number; onAnswer: (r: OcgResponse) => void }) {
  const [picked, setPicked] = useState<number[]>([]);
  if (msg.type !== M.SELECT_CARD && msg.type !== M.SELECT_TRIBUTE && msg.type !== M.SELECT_SUM && msg.type !== M.SELECT_UNSELECT_CARD) return null;
  if (msg.type === M.SELECT_UNSELECT_CARD) {
    return (
      <div className="pick">
        <ul className="pick-list">
          {msg.select_cards.map((c, i) => (
            <li key={`s${i}`}>
              <button type="button" className="pick-row" onClick={() => onAnswer({ type: R.SELECT_UNSELECT_CARD, index: i })}>
                <CardView code={c.code} card={cards.get(c.code)} />
                <span>
                  {cards.get(c.code)?.name ?? c.code}
                  <span className="muted small"> · {c.controller === me ? 'your' : 'AI’s'} {whereOf(c.location)}</span>
                </span>
              </button>
            </li>
          ))}
          {msg.unselect_cards.map((c, i) => (
            <li key={`u${i}`}>
              <button type="button" className="pick-row on" onClick={() => onAnswer({ type: R.SELECT_UNSELECT_CARD, index: msg.select_cards.length + i })}>
                <CardView code={c.code} card={cards.get(c.code)} />
                <span>{cards.get(c.code)?.name ?? c.code} (chosen; tap to undo)</span>
              </button>
            </li>
          ))}
        </ul>
        {(msg.can_finish || msg.can_cancel) && (
          <button type="button" className="btn" onClick={() => onAnswer({ type: R.SELECT_UNSELECT_CARD, index: null })}>
            {msg.can_finish ? 'Done' : 'Cancel'}
          </button>
        )}
      </div>
    );
  }
  const options = msg.selects;
  const must = msg.type === M.SELECT_SUM ? msg.selects_must : [];
  const sum = [...must, ...picked.map((i) => options[i])].reduce((s, c) => s + (('amount' in c ? c.amount : 0) & 0xffff), 0);
  const ok =
    msg.type === M.SELECT_SUM ? sum === msg.amount : picked.length >= Math.max(1, msg.min) && picked.length <= msg.max;
  const toggle = (i: number) => setPicked(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i]);
  const confirm = () =>
    onAnswer(
      msg.type === M.SELECT_SUM
        ? { type: R.SELECT_SUM, indicies: picked }
        : msg.type === M.SELECT_TRIBUTE
          ? { type: R.SELECT_TRIBUTE, indicies: picked }
          : { type: R.SELECT_CARD, indicies: picked },
    );
  return (
    <div className="pick">
      {msg.type === M.SELECT_SUM && (
        <p className="small tabular">
          Total {sum} of {msg.amount}
        </p>
      )}
      <ul className="pick-list">
        {options.map((c, i) => (
          <li key={i}>
            <button type="button" className={`pick-row${picked.includes(i) ? ' on' : ''}`} aria-pressed={picked.includes(i)} onClick={() => toggle(i)}>
              <CardView code={c.code} card={cards.get(c.code)} faceDown={c.code === 0} />
              <span>
                {cards.get(c.code)?.name ?? 'Face-down card'}
                <span className="muted small"> · {c.controller === me ? 'your' : 'AI’s'} {whereOf(c.location)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="actions">
        <button type="button" className="btn primary" disabled={!ok} onClick={confirm}>
          Confirm
        </button>
        {'can_cancel' in msg && msg.can_cancel && (
          <button type="button" className="btn" onClick={() => onAnswer(msg.type === M.SELECT_TRIBUTE ? { type: R.SELECT_TRIBUTE, indicies: null } : { type: R.SELECT_CARD, indicies: null })}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}

/** Declaring a card name, Attribute or Type. */
export function Announce({ msg, cards, onAnswer }: { msg: OcgMessage; cards: Cards; onAnswer: (r: OcgResponse) => void }) {
  const [term, setTerm] = useState('');
  const [picked, setPicked] = useState<number[]>([]);
  const matches = useMemo(() => {
    const t = term.trim().toLowerCase();
    if (t.length < 2) return [];
    return [...cards.values()].filter((c) => !(c.type & TYPE.TOKEN) && c.alias === 0 && c.name.toLowerCase().includes(t)).slice(0, 20);
  }, [term, cards]);
  if (msg.type === M.ANNOUNCE_CARD)
    return (
      <div className="pick">
        <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Type at least 2 letters of the name" aria-label="Card name" autoFocus />
        <ul className="announce-list">
          {matches.map((c) => (
            <li key={c.code}>
              <button type="button" className="btn small" onClick={() => onAnswer({ type: R.ANNOUNCE_CARD, card: c.code })}>
                {c.name}
              </button>
            </li>
          ))}
        </ul>
      </div>
    );
  if (msg.type !== M.ANNOUNCE_ATTRIB && msg.type !== M.ANNOUNCE_RACE) return null;
  const names =
    msg.type === M.ANNOUNCE_ATTRIB
      ? ['EARTH', 'WATER', 'FIRE', 'WIND', 'LIGHT', 'DARK', 'DIVINE']
      : ['Warrior', 'Spellcaster', 'Fairy', 'Fiend', 'Zombie', 'Machine', 'Aqua', 'Pyro', 'Rock', 'Winged Beast', 'Plant', 'Insect', 'Thunder', 'Dragon', 'Beast', 'Beast-Warrior', 'Dinosaur', 'Fish', 'Sea Serpent', 'Reptile', 'Psychic', 'Divine-Beast', 'Creator God', 'Wyrm', 'Cyberse', 'Illusion'];
  const available = BigInt(msg.available);
  const bits = names.map((n, i) => ({ n, bit: 1n << BigInt(i) })).filter((x) => available & x.bit);
  return (
    <div className="pick">
      <div className="announce-chips">
        {bits.map((b, i) => (
          <button key={b.n} type="button" className={`chip${picked.includes(i) ? ' on' : ''}`} onClick={() => setPicked(picked.includes(i) ? picked.filter((x) => x !== i) : [...picked, i])}>
            {b.n}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="btn primary"
        disabled={picked.length !== msg.count}
        onClick={() =>
          onAnswer(
            msg.type === M.ANNOUNCE_ATTRIB
              ? { type: R.ANNOUNCE_ATTRIB, attributes: picked.map((i) => Number(bits[i].bit)) as never }
              : { type: R.ANNOUNCE_RACE, races: picked.map((i) => bits[i].bit) as never },
          )
        }
      >
        Declare
      </button>
    </div>
  );
}

/** A pile (GY, banished, Extra Deck) opened to look through, with any moves its cards have right now. */
export function PileList({ title, list, cards, actionsAt, onCard }: { title: string; list: { key: string; card: BoardCard }[]; cards: Cards; actionsAt: (k: string) => Action[]; onCard: (key: string, code: number) => void }) {
  return (
    <>
      {list.length === 0 && <p className="muted small">Empty.</p>}
      <ul className="pile-grid" aria-label={title}>
        {list.map(({ key, card }) => (
          <li key={key}>
            <CardView code={card.code} card={cards.get(card.code)} faceDown={card.code === 0} lit={actionsAt(key).length > 0} onClick={() => onCard(key, card.code)} />
          </li>
        ))}
      </ul>
    </>
  );
}
