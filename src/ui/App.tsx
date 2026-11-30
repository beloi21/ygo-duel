import { CloudArrowUp, PencilSimple, Plus, Sword, Trash } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { parseCards, type Card } from '../duel/cards';
import type { Deck } from '../duel/protocol';
import { loadSaved, parseDeck, readBinders, storeSaved, type SavedDeck } from '../decks';
import { DeckEditor } from './DeckEditor';
import { Duel } from './Duel';
import { SAMPLE_DECKS } from '../sampleDecks';
import { SHARED_DECKS } from '../sharedDecks';

const SOURCE = 'https://github.com/beloi21/ygo-duel';
const DECKS_FOLDER = `${SOURCE}/tree/main/decks`;

/**
 * GitHub's "new file" page in the shared decks folder, filled in with this deck as a .ydk file. Nothing is saved until
 * the repository's owner presses Commit changes there; the page then rebuilds and the deck shows up on every device.
 */
function shareLink(d: SavedDeck): string {
  const name = d.name.replace(/[\r\n]+/g, ' ').trim() || 'Deck';
  const text = ['#name ' + name, '#main', ...d.deck.main.map(String), '#extra', ...d.deck.extra.map(String), '!side', ''].join('\n');
  const file = `${name.replace(/[^\w\- ]+/g, '').trim().replace(/ +/g, '-') || 'deck'}.ydk`;
  return `${SOURCE}/new/main/decks?filename=${encodeURIComponent(file)}&value=${encodeURIComponent(text)}`;
}

/** Problems that would stop a deck from being played: unknown cards, or too few cards. */
function deckProblems(deck: Deck, cards: Map<number, Card>): string[] {
  const out: string[] = [];
  const unknown = [...deck.main, ...deck.extra].filter((c) => !cards.has(c));
  if (unknown.length) out.push(`${unknown.length} card${unknown.length > 1 ? 's' : ''} not in the card list`);
  if (deck.main.length < 40) out.push(`Main Deck has ${deck.main.length} cards (40 needed)`);
  if (deck.main.length > 60) out.push(`Main Deck has ${deck.main.length} cards (60 at most)`);
  if (deck.extra.length > 15) out.push(`Extra Deck has ${deck.extra.length} cards (15 at most)`);
  return out;
}

function AddDeck({ onAdd }: { onAdd: (d: SavedDeck) => void }) {
  const [name, setName] = useState('');
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const add = () => {
    const deck = parseDeck(text);
    if (deck.main.length === 0) return setError('No cards found. Paste a YDKe link or the contents of a .ydk file.');
    onAdd({ id: `saved:${Date.now().toString(36)}`, name: name.trim() || 'Deck', deck });
    setName('');
    setText('');
    setError('');
  };
  return (
    <details className="add-deck">
      <summary>
        <Plus size={16} aria-hidden="true" /> Add a deck
      </summary>
      <label className="field">
        <span>Name</span>
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Snake-Eye (locals meta)" />
      </label>
      <label className="field">
        <span>YDKe link or .ydk text</span>
        <textarea rows={5} value={text} onChange={(e) => setText(e.target.value)} placeholder={'ydke://…\n\nor\n\n#main\n9674034\n…'} />
      </label>
      <label className="btn small file-pick">
        Choose a .ydk file
        <input type="file" accept=".ydk,text/plain" className="visually-hidden" onChange={(e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          void f.text().then((t) => {
            setText(t);
            if (!name) setName(f.name.replace(/\.ydk$/i, ''));
          });
          e.target.value = '';
        }} />
      </label>
      {error && <p className="error small">{error}</p>}
      <button type="button" className="btn" onClick={add}>
        Save deck
      </button>
    </details>
  );
}

export function App() {
  const [cards, setCards] = useState<Map<number, Card> | null>(null);
  const [loadError, setLoadError] = useState('');
  const [saved, setSaved] = useState<SavedDeck[]>(loadSaved);
  const [binders, setBinders] = useState<SavedDeck[] | null>(null);
  // Oh!-Mi-Yu-Gi's "Duel vs AI" button opens this page with ?deck=<binder id>, to start with that deck chosen.
  const [mine, setMine] = useState(() => {
    const id = new URLSearchParams(location.search).get('deck');
    return id ? `binder:${id}` : '';
  });
  const [theirs, setTheirs] = useState('');
  const [first, setFirst] = useState(true);
  const [duel, setDuel] = useState<{ me: Deck; ai: Deck; first: boolean } | null>(null);
  const [editing, setEditing] = useState<string | null>(null);

  useEffect(() => {
    fetch(`${import.meta.env.BASE_URL}data/cards.json`)
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`HTTP ${r.status}`))))
      .then((rows) => setCards(parseCards(rows)))
      .catch(() => setLoadError('The card list could not be loaded. Check your connection and reload.'));
    void readBinders().then(setBinders);
  }, []);

  const all = useMemo(() => [...(binders ?? []), ...saved, ...SHARED_DECKS], [binders, saved]);
  // Pick decks by default once some exist: the first for you, the second (or the same one) for the AI. Waits for the
  // binders, so a deck asked for in the address isn't replaced before they load.
  useEffect(() => {
    if (binders == null || all.length === 0) return;
    if (!all.some((d) => d.id === mine)) setMine(all[0].id);
    if (!all.some((d) => d.id === theirs)) setTheirs((all[1] ?? all[0]).id);
  }, [all, binders, mine, theirs]);
  const save = (list: SavedDeck[]) => {
    setSaved(list);
    storeSaved(list);
  };
  const pick = (id: string) => all.find((d) => d.id === id);
  const you = pick(mine);
  const them = pick(theirs);
  const problems = cards ? [...(you ? deckProblems(you.deck, cards).map((p) => `Your deck: ${p}`) : []), ...(them ? deckProblems(them.deck, cards).map((p) => `AI deck: ${p}`) : [])] : [];

  if (duel && cards) return <Duel cards={cards} me={duel.me} ai={duel.ai} humanFirst={duel.first} onExit={() => setDuel(null)} />;

  const options = (
    <>
      <option value="">Choose a deck…</option>
      {(binders?.length ?? 0) > 0 && (
        <optgroup label="Your binders (Oh!-Mi-Yu-Gi)">
          {(binders ?? []).map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
      {SHARED_DECKS.length > 0 && (
        <optgroup label="Shared decks (every device)">
          {SHARED_DECKS.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
      {saved.length > 0 && (
        <optgroup label="Saved here">
          {saved.map((d) => (
            <option key={d.id} value={d.id}>
              {d.name}
            </option>
          ))}
        </optgroup>
      )}
    </>
  );

  return (
    <main className="setup">
      <h1 className="page-title">Duel vs AI</h1>
      <p className="lead">
        Practise for your locals: pick your deck and the deck the AI plays, then duel with the full OCG card pool. Before
        each play the AI tries its options ahead in a private copy of the duel and keeps the one that leaves it the best
        board; it saves hand traps and negation for your plays, and attacks when it pays off.
      </p>
      {loadError && <p className="error">{loadError}</p>}
      {!cards && !loadError && <p className="muted" role="status">Loading the card list…</p>}

      <section className="setup-panel">
        <label className="field">
          <span>Your deck</span>
          <select value={mine} onChange={(e) => setMine(e.target.value)}>
            {options}
          </select>
        </label>
        <label className="field">
          <span>The AI’s deck</span>
          <select value={theirs} onChange={(e) => setTheirs(e.target.value)}>
            {options}
          </select>
        </label>
        <div className="field">
          <span className="field-label">You go</span>
          <div className="segmented" role="radiogroup" aria-label="Turn order">
            {[true, false].map((f) => (
              <button key={String(f)} type="button" role="radio" aria-checked={first === f} className={first === f ? 'on' : ''} onClick={() => setFirst(f)}>
                {f ? 'First' : 'Second'}
              </button>
            ))}
          </div>
        </div>
        {problems.length > 0 && (
          <ul className="problems">
            {problems.map((p) => (
              <li key={p} className="warn-text small">
                {p}
              </li>
            ))}
          </ul>
        )}
        <button type="button" className="btn primary" disabled={!cards || !you || !them} onClick={() => you && them && setDuel({ me: you.deck, ai: them.deck, first })}>
          <Sword size={18} aria-hidden="true" /> Start duel
        </button>
        {(!cards || !you || !them) && (
          <p className="muted small" role="status">
            {!cards
              ? 'Waiting for the card list to load…'
              : all.length === 0
                ? 'No decks on this device yet. Add one below, or add the two sample decks.'
                : !you
                  ? 'Choose your deck.'
                  : 'Choose the AI’s deck.'}
          </p>
        )}
      </section>

      {SHARED_DECKS.length > 0 && (
        <section className="setup-panel">
          <h2>Shared decks</h2>
          <p className="muted small">
            The same on every device: they are part of this page. To add or change one, put its .ydk file in the{' '}
            <a href={DECKS_FOLDER} target="_blank" rel="noopener noreferrer">
              decks folder
            </a>{' '}
            (or send it to whoever keeps this page); it shows up here after the next update.
          </p>
          <ul className="saved-list">
            {SHARED_DECKS.map((d) => (
              <li key={d.id}>
                <span>
                  {d.name}{' '}
                  <span className="muted small tabular">
                    {d.deck.main.length} main · {d.deck.extra.length} extra
                  </span>
                  {d.note && <span className="muted small shared-note">{d.note}</span>}
                </span>
                <button
                  type="button"
                  className="btn small"
                  disabled={!cards}
                  onClick={() => {
                    const copy = { id: `saved:${Date.now().toString(36)}`, name: `${d.name} (copy)`, deck: { main: [...d.deck.main], extra: [...d.deck.extra] } };
                    save([...saved, copy]);
                    setEditing(copy.id);
                  }}
                >
                  <PencilSimple size={16} aria-hidden="true" /> Edit a copy
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="setup-panel">
        <h2>Decks saved here</h2>
        {!binders?.length ? (
          <p className="muted small">Your Oh!-Mi-Yu-Gi binders show up here when you open this page from the same site.</p>
        ) : (
          <>
            <p className="muted small">Your Oh!-Mi-Yu-Gi binders can be played as they are; to change one here, edit a copy (the binder itself stays as it is).</p>
            <ul className="saved-list">
              {(binders ?? []).map((d) => (
                <li key={d.id}>
                  <span>
                    {d.name}{' '}
                    <span className="muted small tabular">
                      binder · {d.deck.main.length} main · {d.deck.extra.length} extra
                    </span>
                  </span>
                  <span className="saved-actions">
                  <button
                    type="button"
                    className="btn small"
                    disabled={!cards}
                    onClick={() => {
                      const copy = { id: `saved:${Date.now().toString(36)}`, name: `${d.name} (copy)`, deck: { main: [...d.deck.main], extra: [...d.deck.extra] } };
                      save([...saved, copy]);
                      setEditing(copy.id);
                    }}
                  >
                    <PencilSimple size={16} aria-hidden="true" /> Edit a copy
                  </button>
                  <a className="btn small" href={shareLink(d)} target="_blank" rel="noopener noreferrer" title="Opens GitHub with this deck as a new shared deck file; press Commit changes there">
                    <CloudArrowUp size={16} aria-hidden="true" /> Share to every device
                  </a>
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
        {saved.length === 0 ? (
          <div className="empty-decks">
            <p className="muted small">None yet. Add the decks the AI should play, like this season’s meta decks.</p>
            <button type="button" className="btn small" onClick={() => save([...saved, ...SAMPLE_DECKS])}>
              Add two sample decks
            </button>
          </div>
        ) : (
          <ul className="saved-list">
            {saved.map((d) => (
              <li key={d.id}>
                <span>
                  {d.name}{' '}
                  <span className="muted small tabular">
                    {d.deck.main.length} main · {d.deck.extra.length} extra
                  </span>
                </span>
                <span className="saved-actions">
                  <button type="button" className="btn small" disabled={!cards} onClick={() => setEditing(d.id)} aria-label={`Edit ${d.name}`}>
                    <PencilSimple size={16} aria-hidden="true" /> Edit
                  </button>
                  <button type="button" className="icon-btn" aria-label={`Delete ${d.name}`} onClick={() => save(saved.filter((x) => x.id !== d.id))}>
                    <Trash size={16} aria-hidden="true" />
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        <AddDeck onAdd={(d) => save([...saved, d])} />
      </section>

      {editing && cards && saved.some((d) => d.id === editing) && (
        <DeckEditor
          saved={saved.find((d) => d.id === editing)!}
          cards={cards}
          onClose={() => setEditing(null)}
          onSave={(next) => {
            save(saved.map((d) => (d.id === next.id ? next : d)));
            setEditing(null);
          }}
        />
      )}

      <footer className="setup-foot small muted">
        Runs EDOPro’s duel engine (ygopro-core) and card scripts by Project Ignis, under the{' '}
        <a href="https://www.gnu.org/licenses/agpl-3.0.html" target="_blank" rel="noopener noreferrer">
          GNU AGPL 3.0
        </a>
        . This page’s source code:{' '}
        <a href={SOURCE} target="_blank" rel="noopener noreferrer">
          {SOURCE.replace('https://', '')}
        </a>
        . A free fan-made tool, not affiliated with or endorsed by Konami. Yu-Gi-Oh! is a trademark of Konami.
      </footer>
    </main>
  );
}
