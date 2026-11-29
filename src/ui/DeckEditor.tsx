import { Minus, Plus, Warning, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { isExtraType, TYPE, type Card } from '../duel/cards';
import type { Deck } from '../duel/protocol';
import { parseDeck, type SavedDeck } from '../decks';
import { CardView, typeLine } from './CardView';
import { Details } from './parts';

type Cards = Map<number, Card>;

const KINDS: [string, (c: Card | undefined) => boolean][] = [
  ['Monsters', (c) => !!c && (c.type & TYPE.MONSTER) !== 0],
  ['Spells', (c) => !!c && (c.type & TYPE.SPELL) !== 0],
  ['Traps', (c) => !!c && (c.type & TYPE.TRAP) !== 0],
  ['Unknown cards', (c) => !c],
];

/** Each card once with its copies, in the order first seen. */
function counted(list: number[]): { code: number; n: number }[] {
  const map = new Map<number, number>();
  for (const c of list) map.set(c, (map.get(c) ?? 0) + 1);
  return [...map].map(([code, n]) => ({ code, n }));
}

/**
 * Edits a deck saved on this device: its name, copies of each card, cards added by name, or the whole list replaced
 * by a new YDKe or .ydk. Every card shows as it will in a duel, so a card without a picture is spotted before drawing it.
 */
export function DeckEditor({ saved, cards, onSave, onClose }: { saved: SavedDeck; cards: Cards; onSave: (d: SavedDeck) => void; onClose: () => void }) {
  const [name, setName] = useState(saved.name);
  const [deck, setDeck] = useState<Deck>(saved.deck);
  const [term, setTerm] = useState('');
  const [paste, setPaste] = useState('');
  const [missing, setMissing] = useState<Set<number>>(new Set());
  /** The card whose details are open, with its effect text and Add / Remove buttons. */
  const [info, setInfo] = useState<number | null>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && (info != null ? setInfo(null) : onClose());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, info]);

  const noPicture = (code: number) => setMissing((m) => (m.has(code) ? m : new Set(m).add(code)));
  const copies = (code: number) => deck.main.filter((c) => c === code).length + deck.extra.filter((c) => c === code).length;
  const part = (code: number): keyof Deck => (cards.get(code) && isExtraType(cards.get(code)!.type) ? 'extra' : 'main');
  const add = (code: number) => {
    if (copies(code) >= 3) return;
    const p = part(code);
    setDeck({ ...deck, [p]: [...deck[p], code] });
  };
  const remove = (code: number) => {
    const p: keyof Deck = deck.main.includes(code) ? 'main' : 'extra';
    const at = deck[p].lastIndexOf(code);
    if (at >= 0) setDeck({ ...deck, [p]: deck[p].filter((_, i) => i !== at) });
  };

  const matches = useMemo(() => {
    const t = term.trim().toLowerCase();
    if (t.length < 2) return [];
    return [...cards.values()].filter((c) => c.alias === 0 && !(c.type & TYPE.TOKEN) && c.name.toLowerCase().includes(t)).slice(0, 24);
  }, [term, cards]);

  const groups = [
    ...KINDS.map(([title, test]) => ({ title, list: counted(deck.main).filter((x) => test(cards.get(x.code))) })),
    { title: 'Extra Deck', list: counted(deck.extra) },
  ].filter((g) => g.list.length > 0);
  const missingNames = [...missing].filter((c) => copies(c) > 0).map((c) => cards.get(c)?.name ?? `Card ${c}`);
  const unknown = [...deck.main, ...deck.extra].filter((c) => !cards.has(c)).length;

  return (
    <div className="overlay" role="dialog" aria-modal="true" aria-labelledby="editor-title" onClick={onClose}>
      <div className="dialog editor" onClick={(e) => e.stopPropagation()}>
        <div className="dialog-head">
          <h2 id="editor-title">Edit deck</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close without saving">
            <X size={18} aria-hidden="true" />
          </button>
        </div>
        <label className="field">
          <span>Name</span>
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={80} />
        </label>
        <p className={`small tabular${deck.main.length < 40 || deck.main.length > 60 || deck.extra.length > 15 ? ' warn-text' : ' muted'}`}>
          {deck.main.length} Main Deck (40 to 60) · {deck.extra.length} Extra Deck (up to 15)
        </p>
        {(missingNames.length > 0 || unknown > 0) && (
          <div className="editor-warn" role="status">
            <Warning size={18} aria-hidden="true" />
            <p className="small">
              {missingNames.length > 0 && (
                <>
                  No picture for {missingNames.join(', ')}: {missingNames.length === 1 ? 'it shows' : 'they show'} its name and type in duels
                  instead of art.{' '}
                </>
              )}
              {unknown > 0 && `${unknown} card${unknown > 1 ? 's are' : ' is'} not in the card list and can’t be played.`}
            </p>
          </div>
        )}

        <label className="field">
          <span>Add a card</span>
          <input value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Type at least 2 letters of its name" />
        </label>
        {matches.length > 0 && (
          <ul className="editor-results">
            {matches.map((c) => (
              <li key={c.code}>
                <button type="button" className="result-card" onClick={() => setInfo(c.code)} aria-label={`${c.name}: read its effect`}>
                  <CardView code={c.code} card={c} />
                  <span>
                    <strong>{c.name}</strong>
                    <span className="small muted">{typeLine(c)}</span>
                    {copies(c.code) > 0 && <span className="small tabular">In this deck: {copies(c.code)}</span>}
                  </span>
                </button>
                <button type="button" className="btn small primary" disabled={copies(c.code) >= 3} onClick={() => add(c.code)} aria-label={`Add ${c.name}`}>
                  <Plus size={14} aria-hidden="true" /> Add
                </button>
              </li>
            ))}
          </ul>
        )}

        {groups.map((g) => (
          <section key={g.title} className="editor-group">
            <h3 className="field-label">
              {g.title} <span className="muted tabular">{g.list.reduce((s, x) => s + x.n, 0)}</span>
            </h3>
            <ul className="editor-cards">
              {g.list.map(({ code, n }) => {
                const card = cards.get(code);
                const label = card?.name ?? `Unknown card ${code}`;
                return (
                  <li key={code} className={missing.has(code) || !card ? 'flag' : ''}>
                    <CardView code={code} card={card} onMissing={noPicture} label={`${label}: read its effect`} onClick={() => setInfo(code)} />
                    <span className="editor-name">{label}</span>
                    <span className="editor-count">
                      <button type="button" className="count-btn" onClick={() => remove(code)} aria-label={`One fewer ${label}`}>
                        <Minus size={16} weight="bold" aria-hidden="true" />
                      </button>
                      <span className="tabular" aria-label={`${n} copies`}>
                        ×{n}
                      </span>
                      <button type="button" className="count-btn" onClick={() => add(code)} disabled={!card || copies(code) >= 3} aria-label={`One more ${label}`}>
                        <Plus size={16} weight="bold" aria-hidden="true" />
                      </button>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        ))}
        {groups.length === 0 && <p className="muted small">No cards. Add some above, or paste a list below.</p>}

        <details className="add-deck">
          <summary>Replace with a new list</summary>
          <label className="field">
            <span>YDKe link or .ydk text</span>
            <textarea rows={4} value={paste} onChange={(e) => setPaste(e.target.value)} />
          </label>
          <button
            type="button"
            className="btn small"
            disabled={!paste.trim()}
            onClick={() => {
              const next = parseDeck(paste);
              if (next.main.length) {
                setDeck(next);
                setPaste('');
              }
            }}
          >
            Replace the cards
          </button>
        </details>

        {info != null && cards.get(info) && (
          <div className="card-sheet" role="dialog" aria-label={cards.get(info)!.name} onClick={() => setInfo(null)}>
            <div className="card-sheet-inner" onClick={(e) => e.stopPropagation()}>
              <div className="dialog-head">
                <h2>{cards.get(info)!.name}</h2>
                <button type="button" className="icon-btn" onClick={() => setInfo(null)} aria-label="Close card details" autoFocus>
                  <X size={18} aria-hidden="true" />
                </button>
              </div>
              <Details card={cards.get(info)!} />
              <div className="actions sheet-actions">
                <span className="tabular">In this deck: {copies(info)}</span>
                <button type="button" className="btn" onClick={() => remove(info)} disabled={copies(info) === 0}>
                  <Minus size={16} aria-hidden="true" /> Remove one
                </button>
                <button type="button" className="btn primary" onClick={() => add(info)} disabled={copies(info) >= 3}>
                  <Plus size={16} aria-hidden="true" /> Add one
                </button>
              </div>
              {copies(info) >= 3 && <p className="small muted">3 copies is the most a deck can hold.</p>}
            </div>
          </div>
        )}

        <div className="actions">
          <button type="button" className="btn primary" onClick={() => onSave({ ...saved, name: name.trim() || saved.name, deck })}>
            Save changes
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
