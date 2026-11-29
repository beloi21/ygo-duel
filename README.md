# Duel vs AI

Practise Yu-Gi-Oh! OCG duels in the browser against an AI, with your own decks and the decks you want the AI to
play. A companion page to [Oh!-Mi-Yu-Gi](https://beloi21.github.io/ygo-deck-odds/): when both are served from the same
site, your binders there show up here as decks.

- **Rules:** [EDOPro's duel engine](https://github.com/edo9300/ygopro-core) compiled to WebAssembly
  ([ocgcore-wasm](https://github.com/n1xx1/ocgcore-wasm)), with Project Ignis'
  [card scripts](https://github.com/ProjectIgnis/CardScripts) and [card database](https://github.com/ProjectIgnis/BabelCDB).
- **AI:** rule-based. It scores each choice using what is on the field (summons that build toward its Extra Deck,
  holding hand traps and negation for your plays, attacks that pay off). `npm run arena` pits it against a plain greedy AI.
- **Privacy:** the duel runs entirely on your device.

## Build

Needs Node 22 or later (for `node:sqlite`).

```bash
npm install
npm run update-data  # fetch the latest card scripts and databases, pack them into public/data/, check coverage
npm run build
```

`npm run headless` plays a duel in Node with the AI on both sides, to check the engine works.

## Live page

https://beloi21.github.io/ygo-duel/ (rebuilt by GitHub Actions on each push and every Monday, with the latest card
scripts and databases).

## License

GNU Affero General Public License 3.0 or later (see LICENSE), as the engine and card scripts it runs are under the
AGPL. A free fan-made tool, not affiliated with or endorsed by Konami. Yu-Gi-Oh! is a trademark of Konami.
