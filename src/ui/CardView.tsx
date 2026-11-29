import { useEffect, useState } from 'react';
import { frameOf, TYPE, type Card } from '../duel/cards';

const IMAGES: string = import.meta.env.VITE_CARD_IMAGES ?? '../ygo-deck-odds/cards/';

const ATTRIBUTES: Record<number, string> = { 1: 'EARTH', 2: 'WATER', 4: 'FIRE', 8: 'WIND', 16: 'LIGHT', 32: 'DARK', 64: 'DIVINE' };
const RACES = [
  'Warrior', 'Spellcaster', 'Fairy', 'Fiend', 'Zombie', 'Machine', 'Aqua', 'Pyro', 'Rock', 'Winged Beast', 'Plant', 'Insect',
  'Thunder', 'Dragon', 'Beast', 'Beast-Warrior', 'Dinosaur', 'Fish', 'Sea Serpent', 'Reptile', 'Psychic', 'Divine-Beast',
  'Creator God', 'Wyrm', 'Cyberse', 'Illusion',
];

/** "Effect Monster · Level 4 · FIRE · Pyro", "Quick-Play Spell", and so on. */
export function typeLine(c: Card): string {
  if (c.type & TYPE.SPELL || c.type & TYPE.TRAP) {
    const kind = c.type & TYPE.SPELL ? 'Spell' : 'Trap';
    const sub = c.type & TYPE.QUICKPLAY ? 'Quick-Play' : c.type & TYPE.CONTINUOUS ? 'Continuous' : c.type & TYPE.FIELD ? 'Field' : c.type & TYPE.EQUIP ? 'Equip' : c.type & TYPE.COUNTER ? 'Counter' : c.type & TYPE.RITUAL ? 'Ritual' : 'Normal';
    return `${sub} ${kind}`;
  }
  const frame = frameOf(c.type);
  const kind = frame === 'normal' ? 'Normal' : frame === 'effect' ? 'Effect' : frame[0].toUpperCase() + frame.slice(1);
  const level = c.type & TYPE.LINK ? `Link ${c.level}` : c.type & TYPE.XYZ ? `Rank ${c.level}` : `Level ${c.level}`;
  const race = RACES[Math.log2(c.race || 1)] ?? '';
  return [`${kind} Monster`, level, ATTRIBUTES[c.attribute], race].filter(Boolean).join(' · ');
}

/**
 * A card drawn in the app's style: a brown-and-gold frame tinted by card type, the card's art cropped from its picture,
 * its name, and ATK/DEF (or LINK) for monsters. Face-down cards show the back; Defense Position turns the card sideways.
 */
export function CardView({
  code,
  card,
  faceDown,
  defense,
  atk,
  def,
  overlays,
  lit,
  onClick,
  label,
  onMissing,
}: {
  code: number;
  card?: Card;
  faceDown?: boolean;
  defense?: boolean;
  atk?: number;
  def?: number;
  overlays?: number;
  /** Has a move to make right now. */
  lit?: boolean;
  onClick?: (e: React.MouseEvent<HTMLElement>) => void;
  label?: string;
  /** Called once when the card has no picture (none under its number or its original's). */
  onMissing?: (code: number) => void;
}) {
  // Alternate-art printings have their own numbers, but pictures are often kept only under the original's (the alias).
  const pictures = [code, ...(card?.alias && card.alias !== code ? [card.alias] : [])];
  const [tried, setTried] = useState(0);
  const picture = pictures[tried];
  useEffect(() => {
    if (card && !picture) onMissing?.(code);
    // Report once when the last picture fails; the callback itself changing doesn't matter.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [picture, code, card]);
  const hidden = faceDown || code === 0 || !card;
  const monster = !!card && (card.type & TYPE.MONSTER) !== 0;
  const cls = `dcard${hidden ? ' back' : ` frame-${frameOf(card!.type)}`}${defense ? ' defense' : ''}${lit ? ' lit' : ''}`;
  const name = card?.name ?? 'Face-down card';
  const inner = hidden ? (
    <span className="dcard-back" aria-hidden="true" />
  ) : (
    <>
      <span className="dcard-name">{card!.name}</span>
      <span className="dcard-art" style={picture ? { backgroundImage: `url(${IMAGES}${picture}.jpg)` } : undefined}>
        {picture ? (
          <img key={picture} src={`${IMAGES}${picture}.jpg`} alt="" hidden onError={() => setTried((t) => t + 1)} />
        ) : (
          <span className="dcard-noart">{typeLine(card!)}</span>
        )}
      </span>
      {monster && (
        <span className="dcard-stats tabular">
          {card!.type & TYPE.LINK ? `${atk ?? card!.atk} · L${card!.level}` : `${atk ?? card!.atk}/${def ?? card!.def}`}
        </span>
      )}
      {!!overlays && <span className="dcard-overlays tabular">{overlays}</span>}
    </>
  );
  if (!onClick)
    return (
      <span className={cls} role="img" aria-label={label ?? name}>
        {inner}
      </span>
    );
  return (
    <button type="button" className={cls} onClick={onClick} aria-label={label ?? name}>
      {inner}
    </button>
  );
}
