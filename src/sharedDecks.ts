import { parseDeck, type SavedDeck } from './decks';

/** A deck from the shared list: the same on every device, as it is built into the page. */
export interface SharedDeck extends SavedDeck {
  /** Where the list comes from (the file's "#created" line), if it says. */
  note: string;
}

// Every .ydk file in the repository's decks/ folder, read when the page is built.
const files = import.meta.glob('../decks/*.ydk', { query: '?raw', import: 'default', eager: true }) as Record<string, string>;

/** The shared decks, by name. A file's "#name" line names the deck; without one, the file name does. */
export const SHARED_DECKS: SharedDeck[] = Object.entries(files)
  .map(([path, text]) => {
    const file = path.split('/').pop()!.replace(/\.ydk$/i, '');
    const line = (tag: string) => text.match(new RegExp(`^#${tag}[ \\t]+(.+)$`, 'm'))?.[1].trim() ?? '';
    return { id: `shared:${file}`, name: line('name') || file.replace(/[-_]+/g, ' '), note: line('created'), deck: parseDeck(text) };
  })
  .filter((d) => d.deck.main.length > 0)
  .sort((a, b) => a.name.localeCompare(b.name));
