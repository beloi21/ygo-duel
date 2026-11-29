import type { Deck } from './duel/protocol';

export interface SavedDeck {
  id: string;
  name: string;
  deck: Deck;
}

/** Reads a .ydk file's text or a ydke:// link. Side Deck cards are left out. */
export function parseDeck(text: string): Deck {
  const t = text.trim();
  if (t.startsWith('ydke://')) {
    const [main = '', extra = ''] = t.slice(7).split('!');
    const codes = (b64: string) => {
      const bin = atob(b64);
      const bytes = Uint8Array.from(bin, (c) => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      return Array.from({ length: Math.floor(bytes.length / 4) }, (_, i) => view.getUint32(i * 4, true));
    };
    return { main: codes(main), extra: codes(extra) };
  }
  const deck: Deck = { main: [], extra: [] };
  let part: 'main' | 'extra' | 'side' = 'main';
  for (const raw of t.split(/\r?\n/)) {
    const line = raw.trim();
    if (line === '#main') part = 'main';
    else if (line === '#extra') part = 'extra';
    else if (line === '!side') part = 'side';
    else if (/^\d+$/.test(line) && part !== 'side') deck[part].push(Number(line));
  }
  return deck;
}

const KEY = 'ygo-duel-decks';

/** Decks saved on this device for duels: yours and the ones the AI plays. */
export function loadSaved(): SavedDeck[] {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(list) ? list.filter((d) => d && typeof d.name === 'string' && Array.isArray(d.deck?.main)) : [];
  } catch {
    return [];
  }
}

export function storeSaved(list: SavedDeck[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(list));
  } catch {
    // Storage full or blocked: the decks stay for this visit only.
  }
}

/**
 * The binders saved by Oh!-Mi-Yu-Gi (the deck app), which shares this site's storage when both are served from the
 * same address. Read only; empty when that app has never been opened here.
 */
export function readBinders(): Promise<SavedDeck[]> {
  return new Promise((resolve) => {
    let req: IDBOpenDBRequest;
    try {
      req = indexedDB.open('ygo-consistency');
    } catch {
      return resolve([]);
    }
    // Opening without a version never creates or upgrades the app's database; a brand-new one is just closed.
    req.onupgradeneeded = () => req.transaction?.abort();
    req.onerror = () => resolve([]);
    req.onsuccess = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('decks')) return (db.close(), resolve([]));
      const all = db.transaction('decks', 'readonly').objectStore('decks').getAll();
      all.onerror = () => (db.close(), resolve([]));
      all.onsuccess = () => {
        db.close();
        const expand = (list: unknown) =>
          Array.isArray(list) ? list.flatMap((c: { id?: unknown; count?: unknown }) => (Number.isInteger(c?.id) && Number.isInteger(c?.count) ? Array(Math.min(3, Math.max(0, c.count as number))).fill(c.id) : [])) : [];
        resolve(
          (all.result as { id: string; name: string; main: unknown; extra: unknown }[])
            .filter((d) => d && typeof d.id === 'string')
            .map((d) => ({ id: `binder:${d.id}`, name: String(d.name ?? 'Deck'), deck: { main: expand(d.main), extra: expand(d.extra) } })),
        );
      };
    };
  });
}
