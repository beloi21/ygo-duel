import { OcgLocation, OcgMessageType as M, OcgResponseType as R, type OcgMessage, type OcgResponse } from 'ocgcore-wasm';
import { ArrowsIn, ArrowsOut, Check, Copy, ListBullets, SignOut, X } from '@phosphor-icons/react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { describe, type Card } from '../duel/cards';
import type { Board, BoardCard, ChainMode, Deck, DuelEvent, FromWorker, LogLine, Speed, Spot, ToWorker } from '../duel/protocol';
import { freePlaces } from '../duel/ai';
import { actionsFor, keyOf, promptTitle, whereOf, type Action } from './choices';
import { CardView } from './CardView';
import { Announce, CardPicker, Details, Overlay, PileList } from './parts';

type Cards = Map<number, Card>;
type Prompt = { msg: OcgMessage; me: 0 | 1; retry: boolean };
interface Link {
  link: number;
  code: number;
  mine: boolean;
  at: Spot;
  text: string;
  state: 'waiting' | 'solving' | 'negated';
}

const PHASES: [number, string, string][] = [
  [1, 'DP', 'Draw Phase'],
  [2, 'SP', 'Standby Phase'],
  [4, 'M1', 'Main Phase 1'],
  [8, 'BP', 'Battle Phase'],
  [256, 'M2', 'Main Phase 2'],
  [512, 'EP', 'End Phase'],
];
/** The Battle Phase's steps all count as BP on the phase strip. */
const phaseSlot = (p: number) => (p >= 8 && p <= 128 ? 8 : p);

const SETTINGS_KEY = 'ygo-duel-settings';
function loadSettings(): { chain: ChainMode; speed: Speed } {
  try {
    const s = JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}');
    return { chain: ['auto', 'on', 'off'].includes(s.chain) ? s.chain : 'auto', speed: ['normal', 'fast', 'instant'].includes(s.speed) ? s.speed : 'normal' };
  } catch {
    return { chain: 'auto', speed: 'normal' };
  }
}

/** Picking cards for a choice: on the board when every option is on the field or in the human's hand, else from a list. */
function pickPlan(msg: OcgMessage, me: number): { onBoard: boolean; keys: string[]; chosen: string[] } | null {
  const shown = (c: { controller: number; location: number }) => c.location === OcgLocation.MZONE || c.location === OcgLocation.SZONE || (c.location === OcgLocation.HAND && c.controller === me);
  if (msg.type === M.SELECT_CARD || msg.type === M.SELECT_TRIBUTE || msg.type === M.SELECT_SUM) {
    const all = [...msg.selects, ...(msg.type === M.SELECT_SUM ? msg.selects_must : [])];
    return { onBoard: all.every(shown), keys: msg.selects.map(keyOf), chosen: msg.type === M.SELECT_SUM ? msg.selects_must.map(keyOf) : [] };
  }
  if (msg.type === M.SELECT_UNSELECT_CARD) {
    const all = [...msg.select_cards, ...msg.unselect_cards];
    return { onBoard: all.every(shown), keys: msg.select_cards.map(keyOf), chosen: msg.unselect_cards.map(keyOf) };
  }
  return null;
}

function LpBar({ label, lp, floats, mine, deck }: { label: string; lp: number; floats: { id: number; amount: number }[]; mine: boolean; deck: number }) {
  return (
    <div className={`lp-bar${mine ? ' mine' : ''}`}>
      <span className="lp-name">{label}</span>
      <span className="lp-track" aria-hidden="true">
        <span className="lp-fill" style={{ width: `${Math.max(0, Math.min(100, (lp / 8000) * 100))}%` }} />
      </span>
      <span className="lp-value tabular" aria-label={`${label} Life Points ${lp}`}>
        {lp}
        {floats.map((f) => (
          <span key={f.id} className={`lp-float ${f.amount < 0 ? 'down' : 'up'}`} aria-hidden="true">
            {f.amount > 0 ? '+' : '−'}
            {Math.abs(f.amount)}
          </span>
        ))}
      </span>
      <span className="lp-deck small muted tabular">Deck {deck}</span>
    </div>
  );
}

/** The chain being built, newest link on top; a link turns gold while it resolves and is struck through if negated. */
function ChainStack({ links, cards }: { links: Link[]; cards: Cards }) {
  if (!links.length) return null;
  return (
    <ol className="chain-stack" aria-label="Chain" reversed>
      {[...links].reverse().map((l) => (
        <li key={l.link} className={`chain-link ${l.state}${l.mine ? ' mine' : ''}`}>
          <span className="chain-num tabular">{l.link}</span>
          <span className="chain-card">
            <CardView code={l.code} card={cards.get(l.code)} />
          </span>
          <span className="chain-text">
            <strong>{cards.get(l.code)?.name ?? 'Card'}</strong>
            <span className="small">{l.text}</span>
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The side panel: chain and speed settings, then the duel log, newest at the bottom. */
/** Puts text on the clipboard; older iPhone browsers without the clipboard API get the copy command instead. */
async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const box = document.createElement('textarea');
    box.value = text;
    box.setAttribute('readonly', '');
    box.style.position = 'fixed';
    box.style.opacity = '0';
    document.body.appendChild(box);
    box.select();
    box.setSelectionRange(0, text.length);
    let ok = false;
    try {
      ok = document.execCommand('copy');
    } catch {
      ok = false;
    }
    box.remove();
    return ok;
  }
}

function SidePanel({ log, chain, speed, onChain, onSpeed, onLeave }: { log: LogLine[]; chain: ChainMode; speed: Speed; onChain: (c: ChainMode) => void; onSpeed: (s: Speed) => void; onLeave: () => void }) {
  const list = useRef<HTMLOListElement>(null);
  useEffect(() => {
    // Scroll only the log's own box to its newest line; scrolling the line into view would scroll the whole column
    // (and the hand above it) out of sight.
    const el = list.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [log.length]);
  const [copied, setCopied] = useState<'' | 'yes' | 'no'>('');
  const copyLog = async () => {
    const head = `Duel log · Chain: ${chain} · AI speed: ${speed}`;
    const ok = await copyText([head, '', ...log.map((l) => l.text)].join('\n'));
    setCopied(ok ? 'yes' : 'no');
    setTimeout(() => setCopied(''), 2500);
  };
  return (
    <div className="side-panel">
      <div className="setting">
        <span className="field-label" id="chain-label">
          Chain
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="chain-label">
          {(['auto', 'on', 'off'] as const).map((c) => (
            <button key={c} type="button" role="radio" aria-checked={chain === c} className={chain === c ? 'on' : ''} onClick={() => onChain(c)}>
              {c === 'auto' ? 'Auto' : c === 'on' ? 'On' : 'Off'}
            </button>
          ))}
        </div>
        <p className="small muted">
          {chain === 'auto'
            ? 'Asks after any summon, activation or attack you can respond to, by you or the AI. Your own triggered effects are always asked.'
            : chain === 'on'
              ? 'Asks at every chance you can chain, even when nothing has changed.'
              : 'Asks only for your own triggered effects (and Graveyard effects); otherwise you chain only when you must choose.'}
        </p>
      </div>
      <div className="setting">
        <span className="field-label" id="speed-label">
          AI speed
        </span>
        <div className="segmented" role="radiogroup" aria-labelledby="speed-label">
          {(['normal', 'fast', 'instant'] as const).map((s) => (
            <button key={s} type="button" role="radio" aria-checked={speed === s} className={speed === s ? 'on' : ''} onClick={() => onSpeed(s)}>
              {s === 'normal' ? 'Normal' : s === 'fast' ? 'Fast' : 'Instant'}
            </button>
          ))}
        </div>
      </div>
      <div className="log-head-row">
        <h2 className="field-label log-head">Duel log</h2>
        <button type="button" className="btn small copy-log" onClick={copyLog} disabled={!log.length}>
          {copied === 'yes' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
          {copied === 'yes' ? 'Copied' : copied === 'no' ? 'Couldn’t copy' : 'Copy log'}
        </button>
        <span className="visually-hidden" role="status">
          {copied === 'yes' ? 'Duel log copied' : copied === 'no' ? 'The duel log could not be copied' : ''}
        </span>
      </div>
      <ol className="duel-log" ref={list}>
        {log.map((l, i) => (
          <li key={i} className={`log-${l.who} log-${l.kind}`}>
            {l.text}
          </li>
        ))}
      </ol>
      <button type="button" className="btn small leave" onClick={onLeave}>
        <SignOut size={16} aria-hidden="true" /> Leave duel
      </button>
    </div>
  );
}

/** Action buttons that pop up at a tapped card, as in Master Duel, with Card details at the end. */
function ActionMenu({ rect, actions, onAct, onDetails, onClose }: { rect: DOMRect; actions: Action[]; onAct: (a: Action) => void; onDetails: () => void; onClose: () => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: rect.left, top: rect.top, below: false });
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const w = el.offsetWidth;
    const h = el.offsetHeight;
    const left = Math.max(8, Math.min(window.innerWidth - w - 8, rect.left + rect.width / 2 - w / 2));
    const below = rect.top - h - 8 < 8;
    setPos({ left, top: below ? rect.bottom + 6 : rect.top - h - 6, below });
  }, [rect]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);
  return (
    <div className="menu-shield" onClick={onClose}>
      <div ref={box} className={`action-menu${pos.below ? ' below' : ''}`} style={{ left: pos.left, top: pos.top }} role="menu" onClick={(e) => e.stopPropagation()}>
        {actions.map((a, i) => (
          <button key={i} type="button" role="menuitem" className="btn small primary" autoFocus={i === 0} onClick={() => onAct(a)}>
            {a.label}
          </button>
        ))}
        <button type="button" role="menuitem" className="btn small" onClick={onDetails}>
          Card details
        </button>
      </div>
    </div>
  );
}

export function Duel({ cards, me, ai, humanFirst, onExit }: { cards: Cards; me: Deck; ai: Deck; humanFirst: boolean; onExit: () => void }) {
  const worker = useRef<Worker | null>(null);
  const [loading, setLoading] = useState('Starting…');
  const [board, setBoard] = useState<Board | null>(null);
  const [prompt, setPrompt] = useState<Prompt | null>(null);
  const [log, setLog] = useState<LogLine[]>([]);
  const [links, setLinks] = useState<Link[]>([]);
  const [banner, setBanner] = useState<{ text: string; id: number } | null>(null);
  const [phaseBanner, setPhaseBanner] = useState<{ text: string; id: number } | null>(null);
  const [floats, setFloats] = useState<{ id: number; amount: number; mine: boolean }[]>([]);
  const [attack, setAttack] = useState<{ from: string; to: string | null } | null>(null);
  const [end, setEnd] = useState<{ winner: string; reason: string } | null>(null);
  const [error, setError] = useState('');
  /** When the engine last sent anything, and whether it has been quiet so long that it may be stuck. */
  const heard = useRef(Date.now());
  const answered = useRef(false);
  const lastTap = useRef({ key: '', at: 0 });
  const [stalled, setStalled] = useState(false);
  const [menu, setMenu] = useState<{ key: string; code: number; rect: DOMRect } | null>(null);
  const [details, setDetails] = useState<number | null>(null);
  const [pile, setPile] = useState<{ title: string; side: 0 | 1; which: 'gy' | 'banished' | 'extra' } | null>(null);
  const [picked, setPicked] = useState<string[]>([]);
  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState(loadSettings);
  const [round, setRound] = useState(0);
  const [full, setFull] = useState(() => !!document.fullscreenElement);

  useEffect(() => {
    const onChange = () => setFull(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onChange);
    return () => document.removeEventListener('fullscreenchange', onChange);
  }, []);

  /** Full screen, and on phones turn to landscape (browsers only allow the lock while in full screen). */
  const toggleFullscreen = async () => {
    try {
      if (document.fullscreenElement) {
        screen.orientation?.unlock?.();
        await document.exitFullscreen();
        return;
      }
      await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      const lock = (screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> }).lock;
      await lock?.call(screen.orientation, 'landscape').catch(() => {});
    } catch {
      // Full screen isn't available here (some phones only allow it for video); the layout still fits the window.
    }
  };
  const humanEngine = useRef<0 | 1>(humanFirst ? 0 : 1);

  const saveSettings = (next: typeof settings) => {
    setSettings(next);
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    } catch {
      // Settings stay for this duel only.
    }
    worker.current?.postMessage({ kind: 'settings', chain: next.chain, speed: next.speed } satisfies ToWorker);
  };

  const toKey = (s: Spot) => keyOf({ controller: s.side === 0 ? humanEngine.current : 1 - humanEngine.current, location: s.location, sequence: s.sequence });

  const play = (events: DuelEvent[]) => {
    for (const e of events) {
      if (e.t === 'turn') setBanner({ text: e.mine ? 'Your turn' : 'Opponent’s turn', id: Date.now() + Math.random() });
      if (e.t === 'phase') {
        const named = PHASES.find(([p]) => p === e.phase);
        if (named) setPhaseBanner({ text: named[2], id: Date.now() + Math.random() });
      }
      if (e.t === 'chain') setLinks((l) => [...l.filter((x) => x.link < e.link), { link: e.link, code: e.code, mine: e.mine, at: e.at, text: e.text, state: 'waiting' }]);
      if (e.t === 'solving') setLinks((l) => l.map((x) => (x.link === e.link ? { ...x, state: x.state === 'negated' ? 'negated' : 'solving' } : x)));
      if (e.t === 'negated') setLinks((l) => l.map((x) => (x.link === e.link ? { ...x, state: 'negated' } : x)));
      if (e.t === 'chainEnd') setTimeout(() => setLinks([]), 500);
      if (e.t === 'lp') {
        const id = Date.now() + Math.random();
        setFloats((f) => [...f, { id, amount: e.amount, mine: e.mine }]);
        setTimeout(() => setFloats((f) => f.filter((x) => x.id !== id)), 1400);
      }
      if (e.t === 'attack') {
        setAttack({ from: toKey(e.from), to: e.to ? toKey(e.to) : null });
        setTimeout(() => setAttack(null), 900);
      }
    }
  };

  useEffect(() => {
    const w = new Worker(new URL('../duel/duel.worker.ts', import.meta.url), { type: 'module' });
    worker.current = w;
    heard.current = Date.now();
    setStalled(false);
    w.onerror = () => setError('The duel engine stopped, perhaps because the device ran low on memory. Close other apps or tabs, then start the duel again.');
    w.onmessageerror = () => setError('The duel engine stopped. Start the duel again.');
    w.onmessage = (e: MessageEvent<FromWorker>) => {
      const m = e.data;
      heard.current = Date.now();
      setStalled(false);
      if (m.kind === 'loading') setLoading(`Loading ${m.what}…`);
      if (m.kind === 'update') {
        setLoading('');
        setBoard(m.board);
        if (m.log.length) setLog((l) => [...l, ...m.log].slice(-400));
        play(m.events);
      }
      if (m.kind === 'prompt') {
        answered.current = false;
        humanEngine.current = m.me;
        setPicked([]);
        setPrompt(m);
      }
      if (m.kind === 'end') setEnd(m);
      if (m.kind === 'error') setError(m.message);
    };
    const s = loadSettings();
    w.postMessage({ kind: 'start', base: new URL(import.meta.env.BASE_URL, location.href).href, human: me, ai, humanFirst, chain: s.chain, speed: s.speed } satisfies ToWorker);
    return () => w.terminate();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [me, ai, humanFirst, round]);

  useEffect(() => {
    if (!banner) return;
    const t = setTimeout(() => setBanner(null), 1500);
    return () => clearTimeout(t);
  }, [banner]);

  useEffect(() => {
    if (!phaseBanner) return;
    const t = setTimeout(() => setPhaseBanner(null), 1100);
    return () => clearTimeout(t);
  }, [phaseBanner]);

  // If the engine is quiet for a long time while you wait, or the page comes back from the background (phones pause
  // pages when you switch apps), ask it to send its question again.
  const waitingForEngine = !prompt && !end && !!board;
  useEffect(() => {
    if (!waitingForEngine) return;
    const nudge = () => worker.current?.postMessage({ kind: 'nudge' } satisfies ToWorker);
    const t = setInterval(() => {
      const quiet = Date.now() - heard.current;
      if (quiet > 6000) nudge();
      if (quiet > 15000) setStalled(true);
    }, 3000);
    const onShow = () => {
      if (document.visibilityState === 'visible') nudge();
    };
    document.addEventListener('visibilitychange', onShow);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onShow);
    };
  }, [waitingForEngine]);

  const answer = (response: OcgResponse) => {
    // One answer per question: a double tap would otherwise send the engine two.
    if (answered.current) return;
    answered.current = true;
    heard.current = Date.now();
    setPrompt(null);
    setMenu(null);
    setPile(null);
    setPicked([]);
    worker.current?.postMessage({ kind: 'answer', response } satisfies ToWorker);
  };

  const actions = useMemo(() => (prompt ? actionsFor(prompt.msg, cards) : []), [prompt, cards]);
  const actionsAt = (key: string) => actions.filter((a) => a.at === key);
  const general = actions.filter((a) => !a.at);
  const plan = prompt ? pickPlan(prompt.msg, prompt.me) : null;
  const boardPick = plan?.onBoard ? plan : null;
  const engine = (side: 0 | 1) => (side === 0 ? humanEngine.current : 1 - humanEngine.current);
  const at = (side: 0 | 1, location: number, sequence: number) => keyOf({ controller: engine(side), location, sequence });
  const chainBadges = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const l of links) map.set(toKey(l.at), [...(map.get(toKey(l.at)) ?? []), l.link]);
    return map;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [links]);

  /** Tapping a card: pick it during a choice, open its moves if it has any, otherwise show its details. */
  const tap = (key: string, code: number, el: HTMLElement) => {
    if (boardPick && prompt) {
      const msg = prompt.msg;
      if (msg.type === M.SELECT_UNSELECT_CARD) {
        const i = boardPick.keys.indexOf(key);
        const j = boardPick.chosen.indexOf(key);
        if (i >= 0) return answer({ type: R.SELECT_UNSELECT_CARD, index: i });
        if (j >= 0) return answer({ type: R.SELECT_UNSELECT_CARD, index: msg.select_cards.length + j });
      } else if (boardPick.keys.includes(key)) {
        // A double tap counts once, so it doesn't choose the card and take it back again.
        const now = Date.now();
        if (lastTap.current.key === key && now - lastTap.current.at < 350) return;
        lastTap.current = { key, at: now };
        return setPicked((p) => (p.includes(key) ? p.filter((k) => k !== key) : [...p, key]));
      }
    }
    if (actionsAt(key).length) return setMenu({ key, code, rect: el.getBoundingClientRect() });
    if (code) setDetails(code);
  };

  const confirmPick = () => {
    if (!prompt || !boardPick) return;
    const indicies = picked.map((k) => boardPick.keys.indexOf(k)).filter((i) => i >= 0);
    const t = prompt.msg.type;
    answer(t === M.SELECT_SUM ? { type: R.SELECT_SUM, indicies } : t === M.SELECT_TRIBUTE ? { type: R.SELECT_TRIBUTE, indicies } : { type: R.SELECT_CARD, indicies });
  };

  if (error)
    return (
      <div className="duel-message">
        <p className="error">{error}</p>
        <button className="btn" onClick={onExit}>
          Back to decks
        </button>
      </div>
    );
  if (!board)
    return (
      <div className="duel-message" role="status">
        <p>{loading}</p>
        <p className="muted small">The first duel downloads the engine and every card’s rules (about 7 MB).</p>
      </div>
    );

  const [you, them] = board.sides;

  /** Zones to choose from when the engine asks where a card goes (or which zone to disable), by board key. */
  const placeMsg = prompt && (prompt.msg.type === M.SELECT_PLACE || prompt.msg.type === M.SELECT_DISFIELD) ? prompt.msg : null;
  const places = placeMsg ? freePlaces(placeMsg.field_mask, placeMsg.player, 32, false) : [];
  const placeKeys = places.map((p) => keyOf({ controller: p.player, location: p.location, sequence: p.sequence }));
  const placeCount = placeMsg ? Math.max(1, placeMsg.count) : 0;
  const choosePlace = (key: string) => {
    if (!placeMsg) return;
    const next = picked.includes(key) ? picked.filter((k) => k !== key) : [...picked, key];
    if (next.length < placeCount) return setPicked(next);
    answer({
      type: placeMsg.type === M.SELECT_PLACE ? R.SELECT_PLACE : R.SELECT_DISFIELD,
      places: next.map((k) => places[placeKeys.indexOf(k)]),
    } as OcgResponse);
  };

  const slot = (c: BoardCard | null, side: 0 | 1, location: number, seq: number, label: string) => {
    const key = at(side, location, seq);
    if (placeKeys.includes(key))
      return (
        <button
          key={key}
          type="button"
          className={`zone placeable${picked.includes(key) ? ' picked' : ''}`}
          onClick={() => choosePlace(key)}
          aria-label={`Put it in ${side === 0 ? 'your' : 'the AI’s'} ${label}${seq < 5 ? ` ${seq + 1}` : ''}`}
        >
          {c ? <CardView code={c.code} card={cards.get(c.code)} faceDown={c.code === 0 || (c.position & 10) !== 0} /> : <span className="place-mark">Here</span>}
        </button>
      );
    if (!c) return <div key={key} className={`zone empty${label === 'Field Zone' ? ' field-zone' : ''}`} aria-label={`${side === 0 ? 'Your' : 'AI’s'} ${label}, empty`} />;
    const pickable = !!boardPick && (boardPick.keys.includes(key) || (prompt?.msg.type === M.SELECT_UNSELECT_CARD && boardPick.chosen.includes(key)));
    const isPicked = picked.includes(key) || (!!boardPick && boardPick.chosen.includes(key));
    const cls = ['zone', pickable ? 'pickable' : '', isPicked ? 'picked' : '', attack?.from === key ? 'attacking' : '', attack?.to === key ? 'attacked' : ''].filter(Boolean).join(' ');
    return (
      <div key={key} className={cls}>
        <CardView
          code={c.code}
          card={cards.get(c.code)}
          faceDown={c.code === 0 || (c.position & 10) !== 0}
          defense={location === OcgLocation.MZONE && (c.position & 12) !== 0}
          atk={c.atk}
          def={c.def}
          overlays={c.overlays}
          lit={!boardPick && actionsAt(key).length > 0}
          onClick={(e?: React.MouseEvent<HTMLElement>) => tap(key, c.code, (e?.currentTarget as HTMLElement) ?? document.body)}
          label={`${c.code ? cards.get(c.code)?.name : 'Face-down card'}, ${side === 0 ? 'your' : 'AI’s'} ${label}`}
        />
        {chainBadges.get(key)?.map((n, i) => (
          <span key={n} className="chain-badge tabular" style={{ right: `${-4 + i * 14}px` }} aria-label={`Chain Link ${n}`}>
            {n}
          </span>
        ))}
      </div>
    );
  };
  const pileBtn = (side: 0 | 1, which: 'gy' | 'banished' | 'extra', title: string, short: string, location: number) => {
    const list = board.sides[side][which];
    const lit = actions.some((a) => a.at?.startsWith(`${engine(side)}:${location}:`));
    const top = list[list.length - 1];
    return (
      <button type="button" className={`zone pile${lit ? ' lit' : ''}`} onClick={() => setPile({ title, side, which })} aria-label={`${title}, ${list.length} cards`}>
        {top ? <CardView code={top.code} card={cards.get(top.code)} faceDown={top.code === 0} /> : <span className="pile-label">{short}</span>}
        <span className="pile-count tabular">{list.length}</span>
      </button>
    );
  };
  const deckPile = (side: 0 | 1) => (
    <div className="zone pile" aria-label={`${side === 0 ? 'Your' : 'AI’s'} Deck, ${board.sides[side].deck} cards`}>
      <CardView code={0} faceDown />
      <span className="pile-count tabular">{board.sides[side].deck}</span>
    </div>
  );
  const emz = (pos: 0 | 1) => {
    // The two Extra Monster Zones are shared: the AI's zone 5 sits on your right, its zone 6 on your left.
    const mine = you.monsters[5 + pos];
    const theirs = them.monsters[6 - pos];
    if (mine || (!theirs && placeKeys.includes(at(0, OcgLocation.MZONE, 5 + pos)))) return slot(mine, 0, OcgLocation.MZONE, 5 + pos, 'Extra Monster Zone');
    return slot(theirs, 1, OcgLocation.MZONE, 6 - pos, 'Extra Monster Zone');
  };

  const offBoard = actions.filter((a) => {
    if (!a.at) return false;
    const loc = Number(a.at.split(':')[1]);
    return loc === OcgLocation.DECK || loc === OcgLocation.GRAVE || loc === OcgLocation.REMOVED || loc === OcgLocation.EXTRA || (loc & OcgLocation.OVERLAY) !== 0;
  });
  const phaseButtons = prompt && (prompt.msg.type === M.SELECT_IDLECMD || prompt.msg.type === M.SELECT_BATTLECMD) ? general : [];
  const sum =
    boardPick && prompt?.msg.type === M.SELECT_SUM
      ? [...prompt.msg.selects_must, ...prompt.msg.selects.filter((c) => picked.includes(keyOf(c)))].reduce((s, c) => s + (c.amount & 0xffff), 0)
      : 0;
  const pickOk = (() => {
    if (!boardPick || !prompt) return false;
    const m = prompt.msg;
    if (m.type === M.SELECT_SUM) return sum === m.amount;
    if (m.type === M.SELECT_CARD || m.type === M.SELECT_TRIBUTE) return picked.length >= Math.max(1, m.min) && picked.length <= m.max;
    return false;
  })();

  const side = <SidePanel log={log} chain={settings.chain} speed={settings.speed} onChain={(c) => saveSettings({ ...settings, chain: c })} onSpeed={(s) => saveSettings({ ...settings, speed: s })} onLeave={onExit} />;

  return (
    <div className="duel-screen">
      <div className="duel-main">
        <div className="duel-left top-part">
        <div className="duel-top">
          <LpBar label="AI" lp={them.lp} mine={false} deck={them.deck} floats={floats.filter((f) => !f.mine)} />
          <div className="top-buttons">
            <button type="button" className="icon-btn" onClick={() => void toggleFullscreen()} aria-label={full ? 'Leave full screen' : 'Full screen'} title={full ? 'Leave full screen' : 'Full screen'}>
              {full ? <ArrowsIn size={20} aria-hidden="true" /> : <ArrowsOut size={20} aria-hidden="true" />}
            </button>
            <button type="button" className="icon-btn log-button" onClick={() => setDrawer(true)} aria-label="Duel log and settings" title="Duel log and settings">
              <ListBullets size={20} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="opp-hand" aria-label={`AI hand, ${them.hand.length} cards`}>
          {them.hand.map((_, i) => (
            <CardView key={i} code={0} faceDown />
          ))}
        </div>
        </div>

        <div className="board-wrap">
          <div className="duel-field" aria-label="Field">
            {deckPile(1)}
            {[4, 3, 2, 1, 0].map((s) => slot(them.spells[s], 1, OcgLocation.SZONE, s, 'Spell & Trap Zone'))}
            {pileBtn(1, 'extra', 'AI Extra Deck', 'Extra', OcgLocation.EXTRA)}
            {pileBtn(1, 'gy', 'AI GY', 'GY', OcgLocation.GRAVE)}
            {[4, 3, 2, 1, 0].map((s) => slot(them.monsters[s], 1, OcgLocation.MZONE, s, 'Monster Zone'))}
            {slot(them.spells[5], 1, OcgLocation.SZONE, 5, 'Field Zone')}

            {pileBtn(1, 'banished', 'AI banished', 'Banished', OcgLocation.REMOVED)}
            <div className="zone gap" />
            {emz(0)}
            <div className="zone gap" />
            {emz(1)}
            <div className="zone gap" />
            {pileBtn(0, 'banished', 'Your banished', 'Banished', OcgLocation.REMOVED)}

            {slot(you.spells[5], 0, OcgLocation.SZONE, 5, 'Field Zone')}
            {[0, 1, 2, 3, 4].map((s) => slot(you.monsters[s], 0, OcgLocation.MZONE, s, 'Monster Zone'))}
            {pileBtn(0, 'gy', 'Your GY', 'GY', OcgLocation.GRAVE)}
            {pileBtn(0, 'extra', 'Your Extra Deck', 'Extra', OcgLocation.EXTRA)}
            {[0, 1, 2, 3, 4].map((s) => slot(you.spells[s], 0, OcgLocation.SZONE, s, 'Spell & Trap Zone'))}
            {deckPile(0)}
          </div>
          <ChainStack links={links} cards={cards} />
          {banner && (
            <div key={banner.id} className="turn-banner" role="status">
              {banner.text}
            </div>
          )}
          {phaseBanner && !banner && (
            <div key={phaseBanner.id} className="phase-banner" aria-hidden="true">
              {phaseBanner.text}
            </div>
          )}
        </div>

        <div className="duel-left bottom-part">
        <div className="phase-strip">
          <span className={`turn-tag${board.turnPlayer === 0 ? ' mine' : ''}`}>
            Turn {board.turn} · {board.turnPlayer === 0 ? 'You' : 'AI'}
          </span>
          <ol className="phases" aria-label="Phase">
            {PHASES.map(([p, short, long]) => (
              <li key={p} className={phaseSlot(board.phase) === p ? 'now' : ''} title={long} aria-current={phaseSlot(board.phase) === p ? 'step' : undefined}>
                {short}
              </li>
            ))}
          </ol>
          <span className="phase-actions">
            {phaseButtons.map((a, i) => (
              <button key={i} type="button" className={`btn small${a.label === 'End Turn' ? '' : ' primary'}`} onClick={() => answer(a.response)}>
                {a.label}
              </button>
            ))}
          </span>
        </div>

        <LpBar label="You" lp={you.lp} mine deck={you.deck} floats={floats.filter((f) => f.mine)} />
        <ul className="hand" aria-label={`Your hand, ${you.hand.length} cards`}>
          {you.hand.map((c, i) => {
            const key = at(0, OcgLocation.HAND, i);
            const pickable = !!boardPick && boardPick.keys.includes(key);
            return (
              <li key={i} className={[actionsAt(key).length && !boardPick ? 'up' : '', pickable ? 'pickable' : '', picked.includes(key) ? 'picked' : ''].filter(Boolean).join(' ')}>
                <CardView code={c.code} card={cards.get(c.code)} lit={!boardPick && actionsAt(key).length > 0} onClick={(e?: React.MouseEvent<HTMLElement>) => tap(key, c.code, (e?.currentTarget as HTMLElement) ?? document.body)} />
                {chainBadges.get(key)?.map((n) => (
                  <span key={n} className="chain-badge tabular">
                    {n}
                  </span>
                ))}
              </li>
            );
          })}
        </ul>
        </div>
        <div className="duel-right">
        <section className="side-chain" aria-label="Chain">
          <h2 className="field-label">Chain</h2>
          {links.length ? <ChainStack links={links} cards={cards} /> : <p className="small muted">No chain right now.</p>}
        </section>

        {prompt && !(prompt.msg.type === M.SELECT_IDLECMD || prompt.msg.type === M.SELECT_BATTLECMD) && (
          <section className="prompt" aria-live="polite">
            {prompt.retry && <p className="warn-text small">That choice wasn’t allowed. Try again.</p>}
            <p className="prompt-title">{promptTitle(prompt.msg, cards)}</p>
            {prompt.msg.type === M.SELECT_CHAIN && (
              <p className="small muted">
                {(PHASES.find(([p]) => p === phaseSlot(board.phase)) ?? [0, '', 'This phase'])[2]} · {board.turnPlayer === 0 ? 'your turn' : 'the AI’s turn'}
                {links.length ? ` · chain of ${links.length} so far` : ''}
              </p>
            )}
            {prompt.msg.type === M.SELECT_EFFECTYN && <p className="small muted">{describe(cards, prompt.msg.description)}</p>}
            {prompt.msg.type === M.SELECT_CHAIN && (
              <ul className="chain-options">
                {prompt.msg.selects.map((c, i) => (
                  <li key={i}>
                    <button type="button" className="chain-option" onClick={() => answer({ type: R.SELECT_CHAIN, index: i })}>
                      <span className="chain-card">
                        <CardView code={c.code} card={cards.get(c.code)} />
                      </span>
                      <span>
                        <strong>{cards.get(c.code)?.name}</strong>
                        <span className="small muted"> · {describe(cards, c.description)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            )}
            {placeMsg && (
              <p className="small muted">
                Tap a glowing zone{placeCount > 1 ? ` (${picked.length} of ${placeCount} chosen)` : ''}.
              </p>
            )}
            {placeMsg ? null : boardPick ? (
              <div className="actions">
                <span className="small muted">
                  Tap the glowing cards on the field{prompt.msg.type === M.SELECT_SUM ? ` · total ${sum} of ${prompt.msg.amount}` : ` · ${picked.length} chosen`}
                </span>
                {prompt.msg.type !== M.SELECT_UNSELECT_CARD && (
                  <button type="button" className="btn primary" disabled={!pickOk} onClick={confirmPick}>
                    Confirm
                  </button>
                )}
                {prompt.msg.type === M.SELECT_UNSELECT_CARD && (prompt.msg.can_finish || prompt.msg.can_cancel) && (
                  <button type="button" className="btn" onClick={() => answer({ type: R.SELECT_UNSELECT_CARD, index: null })}>
                    {prompt.msg.can_finish ? 'Done' : 'Cancel'}
                  </button>
                )}
                {(prompt.msg.type === M.SELECT_CARD || prompt.msg.type === M.SELECT_TRIBUTE) && prompt.msg.can_cancel && (
                  <button type="button" className="btn" onClick={() => answer(prompt.msg.type === M.SELECT_TRIBUTE ? { type: R.SELECT_TRIBUTE, indicies: null } : { type: R.SELECT_CARD, indicies: null })}>
                    Cancel
                  </button>
                )}
              </div>
            ) : (
              <CardPicker key={JSON.stringify(prompt.msg, (_, v) => (typeof v === 'bigint' ? String(v) : v))} msg={prompt.msg} cards={cards} me={prompt.me} onAnswer={answer} />
            )}
            <Announce msg={prompt.msg} cards={cards} onAnswer={answer} />
            {general.length > 0 && (
              <div className="actions">
                {general.map((a, i) => (
                  <button key={i} type="button" className={`btn${a.label === 'No' || a.label === 'Don’t chain' ? '' : ' primary'}`} onClick={() => answer(a.response)}>
                    {a.label === 'Don’t chain' ? 'Pass' : a.label}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        {prompt && (prompt.msg.type === M.SELECT_IDLECMD || prompt.msg.type === M.SELECT_BATTLECMD) && (
          <section className="prompt quiet" aria-live="polite">
            <p className="small">
              {prompt.msg.type === M.SELECT_BATTLECMD ? 'Battle Phase: tap a glowing monster to attack.' : 'Your move: tap a glowing card.'} When you are done, use the phase buttons.
            </p>
            {/* On an upright phone the phase buttons sit here, so the phase bar above stays one line high. */}
            <div className="actions phase-actions-inline">
              {phaseButtons.map((a, i) => (
                <button key={i} type="button" className={`btn small${a.label === 'End Turn' ? '' : ' primary'}`} onClick={() => answer(a.response)}>
                  {a.label}
                </button>
              ))}
            </div>
            {offBoard.length > 0 && (
              <div className="actions">
                {offBoard.map((a, i) => (
                  <button key={i} className="btn small" onClick={() => answer(a.response)}>
                    {cards.get(a.code ?? 0)?.name} ({whereOf(Number(a.at!.split(':')[1]))}): {a.label}
                  </button>
                ))}
              </div>
            )}
          </section>
        )}
        {!prompt && !end && (
          <div className="thinking small muted" role="status">
            {board.turnPlayer === 1 ? 'The AI is playing…' : 'Resolving…'}
            {stalled && (
              <span className="stalled">
                This is taking too long.{' '}
                <button type="button" className="btn small" onClick={() => setRound(round + 1)}>
                  Restart duel
                </button>
              </span>
            )}
          </div>
        )}
        <aside className="duel-side">{side}</aside>
        </div>
      </div>
      {drawer && (
        <div className="drawer-shield" onClick={() => setDrawer(false)}>
          <div className="drawer" role="dialog" aria-label="Duel log and settings" onClick={(e) => e.stopPropagation()}>
            <button type="button" className="icon-btn drawer-close" onClick={() => setDrawer(false)} aria-label="Close">
              <X size={18} aria-hidden="true" />
            </button>
            {side}
          </div>
        </div>
      )}

      {menu && (
        <ActionMenu
          rect={menu.rect}
          actions={actionsAt(menu.key)}
          onAct={(a) => answer(a.response)}
          onDetails={() => (setDetails(menu.code), setMenu(null))}
          onClose={() => setMenu(null)}
        />
      )}
      {details != null && cards.get(details) && (
        <Overlay title={cards.get(details)!.name} onClose={() => setDetails(null)}>
          <Details card={cards.get(details)!} />
        </Overlay>
      )}
      {pile && (
        <Overlay title={pile.title} onClose={() => setPile(null)}>
          <PileList
            title={pile.title}
            list={board.sides[pile.side][pile.which].map((card, i) => ({
              key: at(pile.side, pile.which === 'gy' ? OcgLocation.GRAVE : pile.which === 'banished' ? OcgLocation.REMOVED : OcgLocation.EXTRA, i),
              card,
            }))}
            cards={cards}
            actionsAt={actionsAt}
            onCard={(key, code) => {
              setPile(null);
              if (actionsAt(key).length) setMenu({ key, code, rect: new DOMRect(window.innerWidth / 2 - 40, window.innerHeight / 2, 80, 0) });
              else if (code) setDetails(code);
            }}
          />
        </Overlay>
      )}
      {end && (
        <Overlay title={end.winner === 'you' ? 'You win!' : end.winner === 'ai' ? 'The AI wins' : 'Draw'} onClose={onExit}>
          <p className="muted">{end.reason}</p>
          <div className="actions">
            <button
              className="btn primary"
              onClick={() => {
                setEnd(null);
                setBoard(null);
                setLog([]);
                setLinks([]);
                setPrompt(null);
                setRound(round + 1);
              }}
            >
              Rematch
            </button>
            <button className="btn" onClick={onExit}>
              Back to decks
            </button>
          </div>
        </Overlay>
      )}
    </div>
  );
}
