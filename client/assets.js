import { PLAYER_COLORS } from '../shared/protocol.js';

const STATIC_ASSETS = {
  round_table: '/assets/round_table.png',
  prop_bookshelf: '/assets/prop_bookshelf.png',
  prop_fountain: '/assets/prop_fountain.png',
  prop_powerbox: '/assets/prop_powerbox.png',
  prop_vent: '/assets/prop_vent.png',
  prop_security: '/assets/prop_security.png',
  prop_stove: '/assets/prop_stove.png',
  prop_cellar: '/assets/prop_cellar.png',
  prop_candle: '/assets/prop_candle.png',
  prop_fireplace: '/assets/prop_fireplace.png',
  prop_sofa: '/assets/prop_sofa.png',
  prop_kitchen_island: '/assets/prop_kitchen_island.png',
  prop_desk: '/assets/prop_desk.png',
  prop_organ: '/assets/prop_organ.png',
  floor_wood: '/assets/floor_wood.png',
  floor_carpet: '/assets/floor_carpet.png',
  floor_kitchen: '/assets/floor_kitchen.png',
  floor_garden: '/assets/floor_garden.png'
};

export function getSkinByColor(hexColor) {
  const norm = String(hexColor || '').toLowerCase();
  return PLAYER_COLORS.find((c) => c.hex.toLowerCase() === norm) || PLAYER_COLORS[0];
}

export function getCharacterUrl(hexColor) {
  const skin = getSkinByColor(hexColor);
  return `/assets/ai_${skin.id}.png`;
}

export function getBigPortraitUrl(hexColor) {
  const skin = getSkinByColor(hexColor);
  return `/assets/ai_big_${skin.id}.png`;
}

export class ManorAssets {
  constructor(onLoaded = () => {}) {
    this.images = new Map();
    this.loadedCount = 0;
    this.totalCount = 0;
    this.onLoaded = onLoaded;
    this.loadAll();
  }

  loadAll() {
    const entries = Object.entries(STATIC_ASSETS);
    for (const c of PLAYER_COLORS) {
      entries.push([`ai_${c.id}`, `/assets/ai_${c.id}.png`]);
    }
    this.totalCount = entries.length;

    for (const [key, src] of entries) {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => {
        this.images.set(key, img);
        this.loadedCount++;
        if (
          this.loadedCount === this.totalCount ||
          key.startsWith('floor_') ||
          key.startsWith('prop_') ||
          key === 'round_table'
        ) {
          this.onLoaded();
        }
      };
      img.onerror = () => {
        this.loadedCount++;
      };
      img.src = src;
    }

    // Warm up & decode large character portraits with strong references so alert/speaker banners never flash blank
    this.portraitPreload = [];
    for (const c of PLAYER_COLORS) {
      const portrait = new Image();
      portrait.decoding = 'async';
      portrait.src = `/assets/ai_big_${c.id}.png`;
      portrait.decode?.().catch(() => {});
      this.portraitPreload.push(portrait);
    }
  }

  get(key) {
    return this.images.get(key) || null;
  }

  getCharacter(hexColor) {
    const skin = getSkinByColor(hexColor);
    return this.images.get(`ai_${skin.id}`) || this.images.get('ai_deepseek') || null;
  }

  getGoose(hexColor) {
    return this.getCharacter(hexColor);
  }
}
