import { PALETTE, type BusColor } from './engine/model';

// A single 24 × 24 drawing for the roof decal and the matching HUD control.
// Font glyphs vary across platforms, and some devices turn hearts into emoji.
const symbols = {
  '●': { name: 'circle', path: 'M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0Z' },
  '♥': { name: 'heart', path: 'M12 21C10 19 2 14 2 8.5A5.5 5.5 0 0 1 12 5.3A5.5 5.5 0 0 1 22 8.5C22 14 14 19 12 21Z' },
  '◆': { name: 'diamond', path: 'M12 1.5 22.5 12 12 22.5 1.5 12Z' },
  '★': { name: 'star', path: 'M12 1.5 15 8.2 22.5 9 17 14 18.6 21.5 12 17.6 5.4 21.5 7 14 1.5 9 9 8.2Z' },
  '✿': { name: 'flower', path: 'M8 7C7 0 17 0 16 7C23 4 25 14 18 14C23 20 14 25 12 18C10 25 1 20 6 14C-1 14 1 4 8 7ZM15 12a3 3 0 1 0-6 0 3 3 0 1 0 6 0Z' },
  '▲': { name: 'triangle', path: 'M12 2 22.5 21H1.5Z' },
};

export function routeSymbol(color: BusColor) {
  return symbols[PALETTE[color].symbol];
}
