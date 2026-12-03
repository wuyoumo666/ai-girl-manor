import {
  CANDLES,
  CCTV_CAMERAS,
  DOORS,
  POWER_BOX,
  ROOMS,
  ROUND_TABLE,
  SECURITY_DESK,
  TASKS,
  VENTS,
  WALLS,
  WORLD_H,
  WORLD_W
} from '../shared/manorMap.js';
import {
  DUCK_VISION_RADIUS,
  isDuckRole,
  LIGHTS_VISION_RADIUS,
  NORMAL_VISION_RADIUS
} from '../shared/protocol.js';
import { getSkinByColor, ManorAssets } from './assets.js';

const SERVER_TICK_MS = 1000 / 30;

function rectToSegments(r) {
  const x1 = r.x;
  const y1 = r.y;
  const x2 = r.x + r.w;
  const y2 = r.y + r.h;
  return [
    [x1, y1, x2, y1],
    [x2, y1, x2, y2],
    [x2, y2, x1, y2],
    [x1, y2, x1, y1]
  ];
}

const BASE_SEGMENTS = WALLS.flatMap(rectToSegments);

function raySegmentHit(ox, oy, dx, dy, x1, y1, x2, y2) {
  const sx = x2 - x1;
  const sy = y2 - y1;
  const denom = dx * sy - dy * sx;
  if (Math.abs(denom) < 1e-7) return null;
  const qpx = x1 - ox;
  const qpy = y1 - oy;
  const t = (qpx * sy - qpy * sx) / denom;
  const u = (qpx * dy - qpy * dx) / denom;
  if (t >= 0 && u >= 0 && u <= 1) return t;
  return null;
}

function computeVisibilityPolygon(ox, oy, radius, closedDoors = []) {
  const angles = [];
  const rPad = radius + 90;
  const allRects = closedDoors.length ? [...WALLS, ...closedDoors] : WALLS;

  for (const w of allRects) {
    if (w.x + w.w < ox - rPad || w.x > ox + rPad || w.y + w.h < oy - rPad || w.y > oy + rPad) {
      continue;
    }
    const corners = [
      [w.x, w.y],
      [w.x + w.w, w.y],
      [w.x + w.w, w.y + w.h],
      [w.x, w.y + w.h]
    ];
    for (const [cx, cy] of corners) {
      const a = Math.atan2(cy - oy, cx - ox);
      angles.push(a - 0.0007, a, a + 0.0007);
    }
  }

  const ringSteps = 44;
  for (let i = 0; i < ringSteps; i++) {
    angles.push((i / ringSteps) * Math.PI * 2 - Math.PI);
  }
  angles.sort((a, b) => a - b);

  const allSegs = closedDoors.length
    ? [...BASE_SEGMENTS, ...closedDoors.flatMap(rectToSegments)]
    : BASE_SEGMENTS;
  const nearSegs = allSegs.filter(([x1, y1, x2, y2]) => {
    return (
      Math.max(x1, x2) >= ox - rPad &&
      Math.min(x1, x2) <= ox + rPad &&
      Math.max(y1, y2) >= oy - rPad &&
      Math.min(y1, y2) <= oy + rPad
    );
  });

  const pts = [];
  for (const ang of angles) {
    const dx = Math.cos(ang);
    const dy = Math.sin(ang);
    let minT = radius;
    for (const [x1, y1, x2, y2] of nearSegs) {
      const t = raySegmentHit(ox, oy, dx, dy, x1, y1, x2, y2);
      if (t !== null && t < minT) minT = t;
    }
    pts.push({ x: ox + dx * minT, y: oy + dy * minT });
  }
  return pts;
}

export class ManorRenderer2D {
  constructor(canvas, minimapCanvas) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.miniCanvas = minimapCanvas;
    this.miniCtx = minimapCanvas.getContext('2d');

    this.shadowCanvas = document.createElement('canvas');
    this.shadowCtx = this.shadowCanvas.getContext('2d');

    this.assets = new ManorAssets(() => {
      this.mapCache = this.bakeManorFloor();
      this._lobbyDrawnKey = '';
    });
    this.mapCache = this.bakeManorFloor();
    this._lobbyDrawnKey = '';

    this.prevPos = new Map();
    this.currPos = new Map();
    this.animState = new Map();
    this.lastSnapAt = performance.now();
    this.snapInterval = 65;
    this.lastRenderAt = performance.now();

    // Live FX: kill sparks, skill rings, step dust puffs, footsteps, camera shake, CCTV override
    this.particles = [];
    this.greyCache = new Map();
    this.bubbleCache = new Map();
    this.labelScale = 1;
    this.curZoom = 1;
    this.dpr = 1;
    this.viewW = window.innerWidth;
    this.viewH = window.innerHeight;
    this.miniCssW = 0;
    this.miniCssH = 0;
    this.dustPuffs = [];
    this.rings = [];
    this.footprints = [];
    this.lastStepAt = new Map();
    this.shakeUntil = 0;
    this.shakePower = 0;
    this.activeCamIndex = -1; // -1 = normal view; 0..2 = CCTV camera feed

    this.camX = 1110;
    this.camY = 930;
    this.specZoom = 0.48;
    this.specX = 1300;
    this.specY = 930;

    this.resize();
    window.addEventListener('resize', () => this.resize());
    window.addEventListener('orientationchange', () => setTimeout(() => this.resize(), 120));
    window.visualViewport?.addEventListener('resize', () => this.resize());
  }

  getBaseZoom() {
    const minDim = Math.min(this.viewW, this.viewH);
    if (minDim >= 760) return 1.0;
    return Math.max(0.66, Math.min(1.0, minDim / 760 + 0.16));
  }

  resize() {
    // Cap DPR at 1.5 and run fog shadow layer at half-res so high-DPI laptops stay smooth.
    this.dpr = Math.min(1.5, window.devicePixelRatio || 1);
    this.shadowScale = 0.5;
    this.viewW = window.innerWidth;
    this.viewH = window.innerHeight;
    const pw = Math.round(this.viewW * this.dpr);
    const ph = Math.round(this.viewH * this.dpr);
    this.canvas.width = pw;
    this.canvas.height = ph;
    this.shadowCanvas.width = Math.max(1, Math.round(pw * this.shadowScale));
    this.shadowCanvas.height = Math.max(1, Math.round(ph * this.shadowScale));
    this.ctx.imageSmoothingQuality = 'medium';
    this.miniCssW = 0;
    this._lobbyDrawnKey = '';
  }

  // Filtered events may arrive without killer/victim colour, so the tint must be optional.
  triggerKillFX(x, y, color) {
    const now = performance.now();
    const tint = typeof color === 'string' && color ? color : '#facc15';
    this.shakeUntil = now + 320;
    this.shakePower = 11;
    this.rings.push({ x, y, r0: 10, r1: 74, color: '#7dd3fc', born: now, life: 300 });
    for (let i = 0; i < 30; i++) {
      const isSpark = i < 18;
      const ang = Math.random() * Math.PI * 2;
      const spd = isSpark ? 170 + Math.random() * 260 : 60 + Math.random() * 150;
      this.particles.push({
        kind: isSpark ? 'spark' : 'star',
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - (isSpark ? 0 : 40),
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 10,
        size: isSpark ? 2 : 5 + Math.random() * 5,
        color: isSpark ? (i % 2 ? '#e0f2fe' : '#fde047') : i % 3 === 0 ? '#fffbeb' : tint,
        born: now,
        life: isSpark ? 240 + Math.random() * 260 : 620 + Math.random() * 420
      });
    }
  }

  triggerDoorSlamFX() {
    this.shakeUntil = performance.now() + 200;
    this.shakePower = 7;
  }

  triggerMorphFX(x, y) {
    const now = performance.now();
    this.rings.push({ x, y, r0: 14, r1: 78, color: '#c084fc', born: now, life: 520 });
    for (let i = 0; i < 16; i++) {
      const ang = (i / 16) * Math.PI * 2;
      const spd = 45 + Math.random() * 110;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 20,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 7,
        size: 7 + Math.random() * 5,
        color: i % 2 === 0 ? '#d8b4fe' : '#9333ea',
        born: now,
        life: 560 + Math.random() * 260
      });
    }
  }

  triggerBombExplodeFX(x, y) {
    const now = performance.now();
    this.shakeUntil = now + 520;
    this.shakePower = 18;
    this.rings.push({ x, y, r0: 18, r1: 155, color: '#f97316', born: now, life: 560 });
    this.rings.push({ x, y, r0: 10, r1: 105, color: '#facc15', born: now + 60, life: 420 });
    for (let i = 0; i < 36; i++) {
      const ang = Math.random() * Math.PI * 2;
      const spd = 85 + Math.random() * 240;
      this.particles.push({
        x,
        y,
        vx: Math.cos(ang) * spd,
        vy: Math.sin(ang) * spd - 50,
        rot: Math.random() * Math.PI * 2,
        vrot: (Math.random() - 0.5) * 12,
        size: 7 + Math.random() * 8,
        color: i % 3 === 0 ? '#fef08a' : i % 3 === 1 ? '#f97316' : '#ef4444',
        born: now,
        life: 700 + Math.random() * 480
      });
    }
  }

  triggerInspectFX(x, y, hasBlood = false) {
    const now = performance.now();
    this.rings.push({ x, y, r0: 16, r1: 82, color: hasBlood ? '#ef4444' : '#34d399', born: now, life: 640 });
  }

  triggerSwallowFX(x, y) {
    const now = performance.now();
    this.shakeUntil = now + 220;
    this.shakePower = 8;
    this.rings.push({ x, y, r0: 66, r1: 14, color: '#a78bfa', born: now, life: 420 });
  }

  triggerReleaseFX(x, y) {
    const now = performance.now();
    this.rings.push({ x, y, r0: 16, r1: 96, color: '#4ade80', born: now, life: 540 });
  }

  bakeManorFloor() {
    const c = document.createElement('canvas');
    c.width = WORLD_W;
    c.height = WORLD_H;
    const ctx = c.getContext('2d');

    // Deep moonlit Victorian estate grounds (visible around the stepped castle wings & carved courtyards!)
    ctx.fillStyle = '#0c1317';
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);
    for (let gy = 30; gy < WORLD_H; gy += 64) {
      for (let gx = 30; gx < WORLD_W; gx += 64) {
        const jx = gx + (((gx * 13 + gy * 7) % 21) - 10);
        const jy = gy + (((gx * 5 + gy * 17) % 21) - 10);
        const r = 20 + ((gx + gy) % 14);
        ctx.fillStyle = (gx + gy) % 128 === 0 ? 'rgba(20, 48, 36, 0.55)' : 'rgba(15, 36, 30, 0.45)';
        ctx.beginPath();
        ctx.arc(jx, jy, r, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    for (const r of ROOMS) {
      this.drawRoomFloor(ctx, r);
      const [lx, ly] = r.labelPos || [r.x + r.w / 2, r.y + r.h - 40];
      ctx.save();
      ctx.font = 'bold 32px "Microsoft YaHei", serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.lineJoin = 'round';
      ctx.lineWidth = 6;
      ctx.strokeStyle = 'rgba(12, 8, 6, 0.72)';
      ctx.strokeText(r.name, lx, ly);
      ctx.fillStyle = 'rgba(255, 240, 205, 0.74)';
      ctx.fillText(r.name, lx, ly);
      ctx.restore();
    }

    this.drawManorFurniture(ctx);
    this.drawRoundTable(ctx);
    this.drawVents(ctx);
    this.drawWalls(ctx);
    return c;
  }

  fillWithPattern(ctx, rect, assetKey, fallbackColor) {
    const img = this.assets.get(assetKey);
    if (img) {
      const pat = ctx.createPattern(img, 'repeat');
      if (pat) {
        ctx.fillStyle = pat;
        ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
        return true;
      }
    }
    ctx.fillStyle = fallbackColor;
    ctx.fillRect(rect.x, rect.y, rect.w, rect.h);
    return false;
  }

  drawRoomFloor(ctx, r) {
    const boxes = r.zones || [r];
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const z of boxes) {
      if (z.x < minX) minX = z.x;
      if (z.y < minY) minY = z.y;
      if (z.x + z.w > maxX) maxX = z.x + z.w;
      if (z.y + z.h > maxY) maxY = z.y + z.h;
    }
    const bounds = { x: minX, y: minY, w: maxX - minX, h: maxY - minY };

    ctx.save();
    ctx.beginPath();
    for (const z of boxes) {
      ctx.rect(z.x, z.y, z.w, z.h);
    }
    ctx.clip();

    if (r.floor === 'carpet_red') {
      this.fillWithPattern(ctx, bounds, 'floor_wood', '#5a3b28');
      ctx.save();
      ctx.beginPath();
      ctx.rect(r.x + 42, r.y + 42, r.w - 84, r.h - 84);
      ctx.clip();
      this.fillWithPattern(ctx, r, 'floor_carpet', '#7f1d1d');
      ctx.restore();
      ctx.strokeStyle = '#d97706';
      ctx.lineWidth = 6;
      ctx.strokeRect(r.x + 48, r.y + 48, r.w - 96, r.h - 96);
      ctx.strokeStyle = 'rgba(253, 224, 71, 0.45)';
      ctx.lineWidth = 2;
      ctx.strokeRect(r.x + 62, r.y + 62, r.w - 124, r.h - 124);
    } else if (r.floor === 'tile_check') {
      this.fillWithPattern(ctx, bounds, 'floor_kitchen', '#9c9487');
    } else if (r.floor === 'garden') {
      this.fillWithPattern(ctx, bounds, 'floor_garden', '#1f4529');
      ctx.fillStyle = 'rgba(20, 83, 45, 0.42)';
      ctx.fillRect(r.x, r.y, 76, 180);
      ctx.fillRect(r.x + r.w - 76, r.y, 76, 180);
    } else if (r.floor === 'stone') {
      this.fillWithPattern(ctx, bounds, 'floor_garden', '#2d3748');
      ctx.fillStyle = 'rgba(15, 23, 42, 0.56)';
      ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
    } else if (r.floor === 'metal') {
      ctx.fillStyle = '#232c3b';
      ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
      ctx.strokeStyle = 'rgba(250, 204, 21, 0.14)';
      ctx.lineWidth = 2;
      for (let x = bounds.x; x < bounds.x + bounds.w; x += 64) {
        ctx.beginPath();
        ctx.moveTo(x, bounds.y);
        ctx.lineTo(x, bounds.y + bounds.h);
        ctx.stroke();
      }
      for (let y = bounds.y; y < bounds.y + bounds.h; y += 64) {
        ctx.beginPath();
        ctx.moveTo(bounds.x, y);
        ctx.lineTo(bounds.x + bounds.w, y);
        ctx.stroke();
      }
    } else {
      this.fillWithPattern(ctx, bounds, 'floor_wood', '#5a3b28');
      if (r.floor === 'wood_dark') {
        ctx.fillStyle = 'rgba(22, 12, 8, 0.24)';
        ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
      }
    }

    // Subtle interior room ambient border vignette
    const grad = ctx.createRadialGradient(
      r.x + r.w / 2,
      r.y + r.h / 2,
      Math.min(r.w, r.h) * 0.25,
      r.x + r.w / 2,
      r.y + r.h / 2,
      Math.max(bounds.w, bounds.h) * 0.72
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.34)');
    ctx.fillStyle = grad;
    ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
    ctx.restore();
  }

  drawSprite(ctx, key, cx, cy, w, h) {
    const img = this.assets.get(key);
    if (!img) return false;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.42)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.drawImage(img, cx - w / 2, cy - h / 2, w, h);
    ctx.restore();
    return true;
  }

  drawManorFurniture(ctx) {
    // 1. Observatory: telescope ring & desk
    ctx.save();
    ctx.strokeStyle = 'rgba(167, 139, 250, 0.25)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(310, 330, 125, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    this.drawSprite(ctx, 'prop_bookshelf', 270, 268, 140, 82);

    // 2. Library: grand oak bookcases
    this.drawSprite(ctx, 'prop_bookshelf', 1190, 92, 152, 108);
    this.drawSprite(ctx, 'prop_bookshelf', 1200, 206, 232, 92);

    // 3. Kitchen: stove + chef island
    this.drawSprite(ctx, 'prop_stove', 2140, 140, 130, 118);
    this.drawSprite(ctx, 'prop_cellar', 2135, 280, 186, 88);

    // 4. Conservatory: glasshouse fountain
    this.drawSprite(ctx, 'prop_fountain', 2300, 780, 128, 128);

    // 5. Gallery: portrait corridor centerpiece pillar
    this.drawSprite(ctx, 'prop_bookshelf', 700, 705, 86, 124);

    // 7. Lounge: velvet parlor centerpiece
    ctx.save();
    ctx.fillStyle = 'rgba(180, 83, 9, 0.18)';
    ctx.strokeStyle = 'rgba(212, 174, 106, 0.35)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(1720, 690, 210, 150, 18);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
    this.drawSprite(ctx, 'prop_bookshelf', 1830, 760, 140, 82);

    // 8. Chapel: stained-glass sanctuary halo
    ctx.save();
    const g = ctx.createRadialGradient(2300, 1250, 18, 2300, 1250, 155);
    g.addColorStop(0, 'rgba(129, 140, 248, 0.24)');
    g.addColorStop(1, 'rgba(129, 140, 248, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(2300, 1250, 155, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 9. Study: warm fireplace + Retro CCTV Security Console
    ctx.save();
    ctx.fillStyle = '#3c2e28';
    ctx.fillRect(74, 1340, 44, 86);
    ctx.fillStyle = '#f97316';
    ctx.beginPath();
    ctx.arc(102, 1383, 20, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    this.drawSprite(ctx, 'prop_bookshelf', 265, 1230, 168, 86);
    this.drawSprite(ctx, 'prop_security', SECURITY_DESK.x, SECURITY_DESK.y, 126, 110);

    // 10. Garden: Moonlit courtyard fountain
    if (!this.drawSprite(ctx, 'prop_fountain', 960, 1560, 148, 148)) {
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(960, 1560, 48, 0, Math.PI * 2);
      ctx.fill();
    }

    // 11. Cellar: oak wine barrels
    this.drawSprite(ctx, 'prop_cellar', 1645, 1472, 172, 108);

    // 12. Electrical: power breaker panel
    if (!this.drawSprite(ctx, 'prop_powerbox', POWER_BOX.x, POWER_BOX.y, 104, 104)) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(POWER_BOX.x - 28, POWER_BOX.y - 24, 56, 48);
    }

    // Ornate standing candelabras in room corners
    for (const c of CANDLES) {
      this.drawSprite(ctx, 'prop_candle', c.x, c.y, 56, 76);
    }
  }

  drawRoundTable(ctx) {
    const { x, y, radius } = ROUND_TABLE;
    if (this.drawSprite(ctx, 'round_table', x, y, 296, 296)) return;
    ctx.save();
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawVents(ctx) {
    for (const v of VENTS) {
      if (this.drawSprite(ctx, 'prop_vent', v.x, v.y, 64, 64)) continue;
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(v.x - 24, v.y - 18, 48, 36);
    }
  }

  drawWalls(ctx) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.52)';
    ctx.shadowBlur = 16;
    ctx.shadowOffsetY = 6;
    for (const w of WALLS) {
      ctx.fillStyle = '#2c201a';
      ctx.fillRect(w.x, w.y, w.w, w.h);
      ctx.fillStyle = '#4e392b';
      ctx.fillRect(w.x + 2, w.y + 2, Math.max(2, w.w - 4), Math.max(2, w.h - 6));
      ctx.strokeStyle = '#19110d';
      ctx.lineWidth = 2;
      ctx.strokeRect(w.x, w.y, w.w, w.h);
    }
    ctx.restore();
  }

  pushSnapshot(state, now) {
    this.prevPos.clear();
    for (const [id, cur] of this.currPos.entries()) this.prevPos.set(id, { ...cur });
    this.currPos.clear();
    for (const p of state.players || []) {
      if ((!p.visible && p.id !== state.selfId) || p.x < -1000) continue;
      this.currPos.set(p.id, { x: p.x, y: p.y });
      if (!this.prevPos.has(p.id)) this.prevPos.set(p.id, { x: p.x, y: p.y });

      // Leave subtle fading footsteps while walking
      if (p.visible && p.alive && p.speed > 40) {
        const last = this.lastStepAt.get(p.id) || 0;
        if (now - last > 340) {
          this.lastStepAt.set(p.id, now);
          this.footprints.push({ x: p.x, y: p.y + 18, born: now, life: 2100 });
          if (this.footprints.length > 60) this.footprints.shift();
        }
      }
    }
    const elapsed = now - this.lastSnapAt;
    if (elapsed >= 16 && elapsed <= 180) {
      this.snapInterval = this.snapInterval * 0.65 + elapsed * 0.35;
    }
    this.lastSnapAt = now;
    // Disguised Morphlings show up under alias ids, so stale per-id state must not pile up.
    if (this.animState.size > 32) {
      for (const id of this.animState.keys()) if (!this.currPos.has(id)) this.animState.delete(id);
      for (const id of this.lastStepAt.keys()) if (!this.currPos.has(id)) this.lastStepAt.delete(id);
    }
  }

  getInterp(id, fallback, now) {
    const cur = this.currPos.get(id);
    const prev = this.prevPos.get(id);
    if (!cur || !prev) return fallback;
    const t = Math.max(0, Math.min(1, (now - this.lastSnapAt) / Math.max(20, this.snapInterval)));
    return { x: prev.x + (cur.x - prev.x) * t, y: prev.y + (cur.y - prev.y) * t };
  }

  render(state, now) {
    const dtSec = Math.min(0.05, Math.max(0.001, (now - this.lastRenderAt) / 1000));
    this.lastRenderAt = now;
    this._frameDt = dtSec;
    const ctx = this.ctx;
    const w = this.viewW;
    const h = this.viewH;

    if (!state || state.phase === 'lobby') {
      // Static crisp manor backdrop in portal/lobby instead of burning 60fps on a blurred background.
      const key = `${w}x${h}x${this.dpr}`;
      if (this._lobbyDrawnKey === key) return;
      this._lobbyDrawnKey = key;
      ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      ctx.save();
      ctx.translate(w / 2 - 1300 * 0.72, h / 2 - 930 * 0.72);
      ctx.scale(0.72, 0.72);
      ctx.drawImage(this.mapCache, 0, 0);
      ctx.restore();
      return;
    }

    this._lobbyDrawnKey = '';
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);

    const meEntity = state.players.find((p) => p.id === state.selfId && p.x > -1000);
    const godView = state.omniscient;
    const activeCam =
      this.activeCamIndex >= 0 && this.activeCamIndex < CCTV_CAMERAS.length
        ? CCTV_CAMERAS[this.activeCamIndex]
        : null;

    let zoom = this.getBaseZoom();
    if (activeCam) {
      zoom = 1.05 * Math.min(1.0, zoom / 0.85);
      this.camX = activeCam.x;
      this.camY = activeCam.y;
    } else if (godView) {
      if (!Number.isFinite(this.specZoom) || this.specZoom < 0.2 || this.specZoom > 2) {
        this.specZoom = 0.65;
      }
      if (!Number.isFinite(this.specX)) this.specX = 1300;
      if (!Number.isFinite(this.specY)) this.specY = 930;
      zoom = this.specZoom;
      this.camX = this.specX;
      this.camY = this.specY;
    } else if (meEntity) {
      const pos = this.getInterp(meEntity.id, meEntity, now);
      this.camX = Number.isFinite(pos.x) ? pos.x : 1300;
      this.camY = Number.isFinite(pos.y) ? pos.y : 930;
    }
    if (!Number.isFinite(zoom) || zoom <= 0) zoom = 0.85;
    if (!Number.isFinite(this.camX)) this.camX = 1300;
    if (!Number.isFinite(this.camY)) this.camY = 930;
    // Counter-scale world labels when zoomed out (ghost view) so names stay legible.
    this.curZoom = zoom;
    this.labelScale = zoom < 1 ? Math.min(1.8, 1 / zoom) : 1;

    let shakeX = 0;
    let shakeY = 0;
    if (now < this.shakeUntil) {
      const ratio = (this.shakeUntil - now) / 320;
      shakeX = (Math.random() - 0.5) * this.shakePower * ratio;
      shakeY = (Math.random() - 0.5) * this.shakePower * ratio;
    }

    ctx.save();
    ctx.fillStyle = '#0a080f';
    ctx.fillRect(0, 0, w, h);
    ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
    ctx.scale(zoom, zoom);
    ctx.translate(-this.camX, -this.camY);

    // 1. Baked hand-painted manor + soft step dust puffs
    ctx.drawImage(this.mapCache, 0, 0);
    this.drawFootprints(ctx, now);
    this.drawDustPuffs(ctx, now);

    // 2. Closed slammed doors
    const closedDoors = state.closedDoors || [];
    this.drawClosedDoors(ctx, closedDoors);

    // 3. Interactive station beacons (Tasks, Power, Security Desk, Vents, CCTV Nodes)
    const myTaskIds = new Set((state.me?.tasks || []).filter((t) => !t.done).map((t) => t.id));
    this.drawInteractiveBeacons(ctx, state, myTaskIds, now, godView);

    // 4. Fallen AI girls (greyed portrait + ghost wisp)
    for (const b of state.bodies || []) {
      this.drawFallenBody(ctx, b, now);
    }

    // 5. Hand-painted animated Goose/Duck characters
    const drawPlayers = (state.players || [])
      .filter((p) => p.visible && p.x > -1000 && (p.alive || godView))
      .map((p) => ({ p, pos: this.getInterp(p.id, p, now) }))
      .sort((a, b) => a.pos.y - b.pos.y);

    for (const { p, pos } of drawPlayers) {
      this.drawGooseCharacter(ctx, p, pos.x, pos.y, now, godView);
    }

    // 6. Spark/star particles, skill rings & warm candlelight halos
    this.drawRings(ctx, now);
    this.drawParticles(ctx, now);
    this.drawCandleGlows(ctx, now, state.lightsOut);
    ctx.restore();

    // 7. Dynamic 2D Ray-Casted Fog-of-War OR Retro Green CRT CCTV Filter
    if (activeCam) {
      this.drawCctvOverlay(ctx, w, h, activeCam, now);
    } else if (!godView && meEntity) {
      const pos = this.getInterp(meEntity.id, meEntity, now);
      const visRadius =
        isDuckRole(state.me?.roleId)
          ? state.lightsOut
            ? 480
            : DUCK_VISION_RADIUS
          : state.lightsOut
            ? LIGHTS_VISION_RADIUS
            : NORMAL_VISION_RADIUS;
      this.drawDynamicShadowOverlay(pos.x, pos.y, visRadius, zoom, state.lightsOut, closedDoors);
    }

    // 7.5 Overhead speech bubbles drawn ABOVE fog-of-war shadow so bubbles are never darkened at vision edges!
    const speakingPlayers = drawPlayers.filter(({ p }) => p.bubbleText);
    if (speakingPlayers.length) {
      ctx.save();
      ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
      ctx.scale(zoom, zoom);
      ctx.translate(-this.camX, -this.camY);
      for (const { p, pos } of speakingPlayers) {
        ctx.save();
        ctx.translate(pos.x, pos.y - 82);
        ctx.scale(this.labelScale, this.labelScale);
        const top = p.bombLeftSec > 0 && p.alive ? -46 : -24;
        this.drawSpeechBubble(ctx, p.bubbleText, top, pos.x);
        ctx.restore();
      }
      ctx.restore();
    }

    // 8. Minimap
    this.renderMinimap(state, myTaskIds, closedDoors);
  }

  drawFootprints(ctx, now) {
    this.footprints = this.footprints.filter((f) => now - f.born < f.life);
    for (const f of this.footprints) {
      const a = (1 - (now - f.born) / f.life) * 0.2;
      ctx.fillStyle = `rgba(255, 244, 214, ${a})`;
      ctx.beginPath();
      ctx.ellipse(f.x - 5, f.y, 3.6, 2.2, 0, 0, Math.PI * 2);
      ctx.ellipse(f.x + 5, f.y + 2, 3.6, 2.2, 0, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawDustPuffs(ctx, now) {
    this.dustPuffs = this.dustPuffs.filter((d) => now - d.born < d.life);
    for (const d of this.dustPuffs) {
      const t = (now - d.born) / d.life;
      const a = (1 - t) * 0.38;
      const r = d.r0 + t * 4.5;
      ctx.fillStyle = `rgba(255, 248, 232, ${a})`;
      ctx.beginPath();
      ctx.arc(d.x + d.vx * t, d.y + d.vy * t, r, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawRings(ctx, now) {
    this.rings = this.rings.filter((rg) => now - rg.born < rg.life);
    for (const rg of this.rings) {
      const t = (now - rg.born) / rg.life;
      if (t < 0) continue;
      const r = rg.r0 + (rg.r1 - rg.r0) * t;
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - t);
      ctx.strokeStyle = rg.color;
      ctx.lineWidth = 4 * (1 - t * 0.6);
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }
  }

  drawParticles(ctx, now) {
    this.particles = this.particles.filter((pt) => now - pt.born < pt.life);
    for (const pt of this.particles) {
      const t = (now - pt.born) / 1000;
      const a = 1 - (now - pt.born) / pt.life;
      const gravity = pt.kind === 'spark' ? 30 : 140;
      const px = pt.x + pt.vx * t * (1 - t * 0.4);
      const py = pt.y + pt.vy * t + gravity * t * t;
      ctx.save();
      ctx.globalAlpha = Math.max(0, a);
      if (pt.kind === 'spark') {
        this.drawSparkStreak(ctx, pt, px, py);
      } else {
        ctx.translate(px, py);
        ctx.rotate(pt.rot + pt.vrot * t);
        if (pt.kind === 'star') {
          this.drawStarShard(ctx, pt.size, pt.color);
        } else {
          ctx.fillStyle = pt.color;
          ctx.strokeStyle = '#1c1614';
          ctx.lineWidth = 1.5;
          ctx.beginPath();
          ctx.ellipse(0, 0, pt.size, pt.size * 0.45, 0, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
      }
      ctx.restore();
    }
  }

  drawSparkStreak(ctx, pt, px, py) {
    const sp = Math.hypot(pt.vx, pt.vy) || 1;
    const ux = pt.vx / sp;
    const uy = pt.vy / sp;
    const len = 16;
    ctx.globalCompositeOperation = 'lighter';
    ctx.strokeStyle = pt.color;
    ctx.lineWidth = 2.2;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(px, py);
    // One zig-zag kink so the streak reads as electricity, not a plain line
    ctx.lineTo(px - ux * len * 0.5 + uy * 3.5, py - uy * len * 0.5 - ux * 3.5);
    ctx.lineTo(px - ux * len, py - uy * len);
    ctx.stroke();
  }

  drawStarShard(ctx, s, color) {
    const k = s * 0.3;
    ctx.fillStyle = color;
    ctx.strokeStyle = 'rgba(28, 22, 20, 0.7)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(0, -s);
    ctx.lineTo(k, -k);
    ctx.lineTo(s, 0);
    ctx.lineTo(k, k);
    ctx.lineTo(0, s);
    ctx.lineTo(-k, k);
    ctx.lineTo(-s, 0);
    ctx.lineTo(-k, -k);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
  }

  drawCandleGlows(ctx, now, lightsOut) {
    if (lightsOut) return;
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < CANDLES.length; i++) {
      const c = CANDLES[i];
      const flick = 1 + Math.sin(now * 0.011 + i * 2.1) * 0.08;
      const r = 115 * flick;
      const g = ctx.createRadialGradient(c.x, c.y - 16, 4, c.x, c.y - 16, r);
      g.addColorStop(0, 'rgba(253, 186, 116, 0.28)');
      g.addColorStop(0.45, 'rgba(245, 158, 11, 0.11)');
      g.addColorStop(1, 'rgba(245, 158, 11, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c.x, c.y - 16, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawClosedDoors(ctx, closedDoors) {
    for (const d of closedDoors) {
      ctx.save();
      ctx.fillStyle = '#451a03';
      ctx.strokeStyle = '#f59e0b';
      ctx.lineWidth = 3;
      ctx.fillRect(d.x, d.y, d.w, d.h);
      ctx.strokeRect(d.x, d.y, d.w, d.h);
      // Heavy iron bars across locked door
      ctx.strokeStyle = '#0f172a';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(d.x, d.y);
      ctx.lineTo(d.x + d.w, d.y + d.h);
      ctx.moveTo(d.x + d.w, d.y);
      ctx.lineTo(d.x, d.y + d.h);
      ctx.stroke();
      // Countdown padlock pill
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      ctx.fillStyle = 'rgba(153, 27, 27, 0.94)';
      ctx.beginPath();
      ctx.roundRect(cx - 28, cy - 13, 56, 26, 9);
      ctx.fill();
      ctx.fillStyle = '#fef08a';
      ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(`🔒 ${d.leftSec}s`, cx, cy + 1);
      ctx.restore();
    }
  }

  drawInteractiveBeacons(ctx, state, myTaskIds, now, godView) {
    const pulse = 0.6 + Math.sin(now * 0.007) * 0.35;

    for (const t of TASKS) {
      const isMine = myTaskIds.has(t.id);
      if (!isMine && !godView) continue;
      ctx.save();
      ctx.strokeStyle = isMine ? `rgba(250, 204, 21, ${pulse})` : 'rgba(148, 163, 184, 0.35)';
      ctx.lineWidth = isMine ? 4 : 2;
      ctx.beginPath();
      ctx.arc(t.x, t.y, isMine ? 38 : 24, 0, Math.PI * 2);
      ctx.stroke();
      if (isMine) this.drawTaskLabel(ctx, t);
      ctx.restore();
    }

    // Security Desk glowing prompt
    ctx.save();
    ctx.strokeStyle = `rgba(74, 222, 128, ${0.4 + Math.sin(now * 0.005) * 0.3})`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(SECURITY_DESK.x, SECURITY_DESK.y, 52, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.beginPath();
    ctx.roundRect(SECURITY_DESK.x - 42, SECURITY_DESK.y + 46, 84, 20, 7);
    ctx.fill();
    ctx.fillStyle = '#86efac';
    ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('📺 庄园监控台', SECURITY_DESK.x, SECURITY_DESK.y + 60);
    ctx.restore();

    // 3 CCTV Camera lenses with pulsing crimson LED whenever anyone is watching!
    for (const cam of CCTV_CAMERAS) {
      ctx.save();
      ctx.fillStyle = '#1e293b';
      ctx.strokeStyle = '#94a3b8';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(cam.x, cam.y - 34, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const ledOn = state.camerasActive && Math.floor(now / 420) % 2 === 0;
      ctx.fillStyle = ledOn ? '#ef4444' : '#334155';
      ctx.beginPath();
      ctx.arc(cam.x + 5, cam.y - 38, 4, 0, Math.PI * 2);
      ctx.fill();
      if (state.camerasActive) {
        ctx.strokeStyle = 'rgba(239, 68, 68, 0.45)';
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.arc(cam.x, cam.y - 34, 16 + Math.sin(now * 0.01) * 3, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    if (state.lightsOut) {
      const lp = 0.5 + Math.abs(Math.sin(now * 0.01)) * 0.5;
      ctx.save();
      ctx.strokeStyle = `rgba(239, 68, 68, ${lp})`;
      ctx.lineWidth = 6;
      ctx.beginPath();
      ctx.arc(POWER_BOX.x, POWER_BOX.y, 52, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    if (state.me?.canVent || godView) {
      for (const v of VENTS) {
        ctx.save();
        ctx.strokeStyle = 'rgba(244, 63, 94, 0.78)';
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(v.x, v.y, 35, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  drawTaskLabel(ctx, t) {
    const name = t.label.length > 12 ? `${t.label.slice(0, 12)}…` : t.label;
    const text = `${t.icon} ${name}`;
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pw = ctx.measureText(text).width + 18;
    ctx.fillStyle = 'rgba(24, 18, 22, 0.86)';
    ctx.strokeStyle = 'rgba(250, 204, 21, 0.45)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(t.x - pw / 2, t.y + 40, pw, 22, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fde047';
    ctx.fillText(text, t.x, t.y + 51.5);
  }

  drawCctvOverlay(ctx, w, h, cam, now) {
    ctx.save();
    ctx.fillStyle = 'rgba(6, 40, 22, 0.22)';
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.16)';
    for (let y = 0; y < h; y += 4) ctx.fillRect(0, y, w, 1.5);

    // Vignette CRT border
    const grad = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.3, w / 2, h / 2, Math.max(w, h) * 0.65);
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.68)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);

    // Corner REC badge
    const blink = Math.floor(now / 500) % 2 === 0;
    ctx.fillStyle = blink ? '#ef4444' : '#7f1d1d';
    ctx.beginPath();
    ctx.arc(40, 128, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#86efac';
    ctx.font = 'bold 16px monospace';
    ctx.fillText(`REC  LIVE CCTV // ${cam.name}`, 56, 134);
    ctx.restore();
  }

  drawDynamicShadowOverlay(vx, vy, radius, zoom, lightsOut, closedDoors = []) {
    const sctx = this.shadowCtx;
    const w = this.viewW;
    const h = this.viewH;
    const scale = this.dpr * (this.shadowScale || 0.5);
    sctx.setTransform(scale, 0, 0, scale, 0, 0);
    sctx.clearRect(0, 0, w, h);

    sctx.fillStyle = lightsOut ? 'rgba(4, 6, 14, 0.95)' : 'rgba(10, 10, 18, 0.80)';
    sctx.fillRect(0, 0, w, h);

    const poly = computeVisibilityPolygon(vx, vy, radius, closedDoors);
    if (poly.length < 3) return;

    const toScreenX = (wx) => w / 2 + (wx - this.camX) * zoom;
    const toScreenY = (wy) => h / 2 + (wy - this.camY) * zoom;
    const sx = toScreenX(vx);
    const sy = toScreenY(vy);
    const sr = radius * zoom;

    sctx.save();
    sctx.globalCompositeOperation = 'destination-out';
    sctx.beginPath();
    sctx.moveTo(toScreenX(poly[0].x), toScreenY(poly[0].y));
    for (let i = 1; i < poly.length; i++) {
      sctx.lineTo(toScreenX(poly[i].x), toScreenY(poly[i].y));
    }
    sctx.closePath();

    const grad = sctx.createRadialGradient(sx, sy, sr * 0.25, sx, sy, sr);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.75, 'rgba(0,0,0,0.92)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = grad;
    sctx.fill();
    sctx.restore();

    this.ctx.drawImage(this.shadowCanvas, 0, 0, w, h);
  }

  // Grey copy of the victim's own portrait, baked once per skin (per-frame filters are too slow).
  getGreyPortrait(color) {
    const skin = getSkinByColor(color);
    const cached = this.greyCache.get(skin.id);
    if (cached) return cached;
    const img = this.assets.get(`ai_${skin.id}`);
    if (!img) return null;
    const size = 192;
    const c = document.createElement('canvas');
    c.width = size;
    c.height = size;
    const g = c.getContext('2d');
    g.drawImage(img, 0, 0, size, size);
    try {
      const data = g.getImageData(0, 0, size, size);
      const px = data.data;
      for (let i = 0; i < px.length; i += 4) {
        const l = px[i] * 0.3 + px[i + 1] * 0.59 + px[i + 2] * 0.11;
        px[i] = l * 0.74;
        px[i + 1] = l * 0.78;
        px[i + 2] = l * 0.9;
      }
      g.putImageData(data, 0, 0);
    } catch {
      g.globalCompositeOperation = 'source-atop';
      g.fillStyle = 'rgba(40, 46, 64, 0.6)';
      g.fillRect(0, 0, size, size);
    }
    this.greyCache.set(skin.id, c);
    return c;
  }

  drawFallenBody(ctx, body, now) {
    ctx.save();
    ctx.translate(body.x, body.y);

    const pulse = 0.45 + Math.sin(now * 0.007) * 0.3;
    ctx.strokeStyle = `rgba(239, 68, 68, ${pulse})`;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.ellipse(0, 8, 58, 26, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = 'rgba(0,0,0,0.4)';
    ctx.beginPath();
    ctx.ellipse(0, 14, 46, 11, 0, 0, Math.PI * 2);
    ctx.fill();

    const grey = this.getGreyPortrait(body.color);
    if (grey) {
      ctx.save();
      ctx.translate(0, 4);
      ctx.rotate(-Math.PI / 2 + 0.14);
      ctx.drawImage(grey, -50, -50, 100, 100);
      ctx.restore();
    } else {
      ctx.fillStyle = '#64748b';
      ctx.beginPath();
      ctx.ellipse(0, 4, 30, 12, 0, 0, Math.PI * 2);
      ctx.fill();
    }
    this.drawGhostWisp(ctx, -16, -30 + Math.sin(now * 0.004) * 4, now);

    ctx.translate(0, -44);
    ctx.scale(this.labelScale, this.labelScale);
    const label = `⚡ ${body.victimName || '倒地选手'}`;
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pw = ctx.measureText(label).width + 16;
    ctx.fillStyle = 'rgba(40, 10, 16, 0.82)';
    ctx.beginPath();
    ctx.roundRect(-pw / 2, -10, pw, 20, 8);
    ctx.fill();
    ctx.fillStyle = '#fecaca';
    ctx.fillText(label, 0, 0.5);
    ctx.restore();
  }

  drawGhostWisp(ctx, x, y, now) {
    const wave = Math.sin(now * 0.012) * 2;
    ctx.save();
    ctx.translate(x, y);
    ctx.globalAlpha = 0.6 + Math.sin(now * 0.005) * 0.15;
    ctx.fillStyle = '#e0f2fe';
    ctx.shadowColor = '#7dd3fc';
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(0, 0, 9, Math.PI, 0);
    ctx.lineTo(9, 10);
    ctx.quadraticCurveTo(6, 7 + wave, 3, 10);
    ctx.quadraticCurveTo(0, 7 - wave, -3, 10);
    ctx.quadraticCurveTo(-6, 7 + wave, -9, 10);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#1e293b';
    ctx.beginPath();
    ctx.arc(-3, -1, 1.6, 0, Math.PI * 2);
    ctx.moveTo(4.6, -1);
    ctx.arc(3, -1, 1.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawGooseCharacter(ctx, p, x, y, now, godView) {
    ctx.save();
    ctx.translate(x, y);
    if (!p.alive) ctx.globalAlpha = 0.45;

    const dt = this._frameDt || 0.016;
    const moving = p.speed > 16 && !p.doingTask;
    let anim = this.animState.get(p.id);
    if (!anim) {
      anim = {
        phase: (x * 0.03) % (Math.PI * 2),
        walkBlend: 0,
        prevCos: 0
      };
      this.animState.set(p.id, anim);
    }

    // Smooth walk start/stop easing (no hard pop!) + clean instant horizontal mirror (no paper-thin squish!)
    const targetBlend = moving ? 1 : 0;
    anim.walkBlend += (targetBlend - anim.walkBlend) * Math.min(1, dt * 10);
    const dir = p.facing >= 0 ? 1 : -1;

    if (anim.walkBlend > 0.02) {
      const speedRatio = Math.max(0.5, Math.min(1.2, (p.speed || 160) / 210));
      anim.phase += speedRatio * dt * 8.2;
    }

    const w = anim.walkBlend;
    const s = Math.sin(anim.phase);
    const c = Math.cos(anim.phase);

    // Emit subtle dust puff right when a foot plants solidly (c crosses zero, i.e., |s| hits peak)
    if (w > 0.45 && p.alive && anim.prevCos * c <= 0 && Math.abs(c) > 0.02) {
      this.dustPuffs.push({
        x: x - dir * 6 + (Math.random() - 0.5) * 4,
        y: y + 22,
        vx: -dir * (6 + Math.random() * 5),
        vy: -(3 + Math.random() * 3),
        r0: 2.2,
        born: now,
        life: 300
      });
      if (this.dustPuffs.length > 48) this.dustPuffs.shift();
    }
    anim.prevCos = c;

    // Ground ring in the player's own colour: links the sprite to minimap dots and vote chips
    const ringRx = 30 - Math.abs(c) * 2 * w;
    ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
    ctx.beginPath();
    ctx.ellipse(0, 26, ringRx, 9, 0, 0, Math.PI * 2);
    ctx.fill();
    const baseAlpha = ctx.globalAlpha;
    ctx.fillStyle = p.color || '#e5e7eb';
    ctx.strokeStyle = p.color || '#e5e7eb';
    ctx.lineWidth = 2.4;
    ctx.beginPath();
    ctx.ellipse(0, 26, ringRx + 4, 11.5, 0, 0, Math.PI * 2);
    ctx.globalAlpha = baseAlpha * 0.22;
    ctx.fill();
    ctx.globalAlpha = baseAlpha * 0.85;
    ctx.stroke();
    ctx.globalAlpha = baseAlpha;

    // Subtle speaking voice ring
    if (p.talking) {
      ctx.strokeStyle = '#4ade80';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.ellipse(0, 26, 40 + Math.sin(now * 0.02) * 3, 15, 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Animated alternating stepping shadows under hem so walking reads as real footsteps, not flat sliding
    if (w > 0.12 && p.alive) {
      ctx.fillStyle = 'rgba(18, 12, 24, 0.58)';
      const footSpan = 6.5 * s * w;
      const lLift = Math.max(0, c) * 3.8 * w;
      const rLift = Math.max(0, -c) * 3.8 * w;
      ctx.beginPath();
      ctx.ellipse(-5 - footSpan, 24 - lLift, 4.6, 2.4, 0, 0, Math.PI * 2);
      ctx.ellipse(5 + footSpan, 24 - rLift, 4.6, 2.4, 0, 0, Math.PI * 2);
      ctx.fill();
    }

    // Lively chibi gait + idle breathing sway so characters never look like frozen cutouts
    const idleBreath = Math.sin(now * 0.0032 + anim.phase * 0.25) * 0.015 * (1 - w);
    const idleSway = Math.sin(now * 0.0021 + x * 0.01) * 0.012 * (1 - w);
    const chatNod = p.bubbleText ? Math.sin(now * 0.014) * 0.02 : 0;
    const taskSway = p.doingTask ? Math.sin(now * 0.008) * 0.032 : 0;
    const tilt = s * 0.048 * w + idleSway + chatNod + taskSway;
    const stepLift = Math.abs(c) * 2.6 * w + Math.max(0, idleBreath * 55);
    const strideShiftX = s * 1.1 * w;
    const squashY = 1 - Math.abs(s) * 0.016 * w + Math.abs(c) * 0.012 * w + idleBreath;

    ctx.save();
    ctx.translate(strideShiftX, 24 - stepLift);
    ctx.rotate(tilt);
    ctx.scale(dir / squashY, squashY);

    const sprite = this.assets.getCharacter(p.color);
    if (sprite) {
      ctx.drawImage(sprite, -56, -108, 112, 112);
    } else {
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(0, -30, 24, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();

    // Smooth golden working aura + orbiting sparkles while doing a task
    if (p.doingTask && p.alive) {
      const ringPulse = 0.5 + Math.sin(now * 0.008) * 0.25;
      ctx.save();
      ctx.strokeStyle = `rgba(250, 204, 21, ${ringPulse})`;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([7, 5]);
      ctx.beginPath();
      ctx.arc(0, 4, 40, now * 0.003, now * 0.003 + Math.PI * 1.65);
      ctx.stroke();
      ctx.setLineDash([]);
      for (let i = 0; i < 3; i++) {
        const ang = now * 0.0045 + (i * Math.PI * 2) / 3;
        const sx = Math.cos(ang) * 38;
        const sy = Math.sin(ang) * 24 - 4;
        ctx.fillStyle = '#fef08a';
        ctx.beginPath();
        ctx.arc(sx, sy, 2.6, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (p.bombLeftSec > 0 && p.alive) this.drawBombAura(ctx, p.bombLeftSec, now);

    // Morphling disguise aura (visible ONLY to self, Duck mates, or godView!)
    if (p.morphedAs && p.alive) {
      ctx.save();
      ctx.strokeStyle = 'rgba(192, 132, 252, 0.85)';
      ctx.lineWidth = 2.5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(0, 2, 40, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }

    // Labels anchored just above the sprite's head, counter-scaled for zoomed-out ghost view (bubbles drawn post-fog!)
    ctx.save();
    ctx.translate(0, -82);
    ctx.scale(this.labelScale, this.labelScale);
    let top = this.drawNameplate(ctx, p, godView);
    if (p.bombLeftSec > 0 && p.alive) top = this.drawBombPill(ctx, p.bombLeftSec, top);
    void top;
    ctx.restore();

    if (p.doingTask) {
      ctx.fillStyle = '#fde047';
      ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('✨ 忙碌中…', 0, 46);
    }
    ctx.restore();
  }

  drawBombAura(ctx, leftSec, now) {
    // Last 5 seconds: faster pulse and a wider, filled ring so the danger reads at a glance
    const urgent = leftSec <= 5;
    const wave = Math.abs(Math.sin(now * (urgent ? 0.045 : 0.018)));
    const r = urgent ? 50 + wave * 12 : 40 + Math.sin(now * 0.02) * 3;
    ctx.save();
    ctx.strokeStyle = `rgba(239, 68, 68, ${0.55 + wave * 0.45})`;
    ctx.lineWidth = urgent ? 6 : 4;
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.stroke();
    if (urgent) {
      ctx.fillStyle = `rgba(239, 68, 68, ${0.08 + wave * 0.14})`;
      ctx.fill();
    }
    ctx.restore();
  }

  drawNameplate(ctx, p, godView) {
    ctx.font = 'bold 13px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    const isDuck = isDuckRole(p.roleId);
    const roleSuffix =
      p.roleId !== 'unknown' && (godView || isDuck || p.roleId === 'pelican') ? ` [${p.roleName}]` : '';
    const morphTag = p.morphedAs ? ` 🎭→${p.morphedAs}(${p.morphedLeftSec}s)` : '';
    const bellyTag = p.swallowedCount > 0 ? ` 🦅肚${p.swallowedCount}` : '';
    const label = `${p.talking ? '🎙️ ' : ''}${p.name}${roleSuffix}${morphTag}${bellyTag}`;
    const pw = ctx.measureText(label).width + 30;
    ctx.fillStyle = 'rgba(15, 12, 22, 0.84)';
    ctx.beginPath();
    ctx.roundRect(-pw / 2, -22, pw, 21, 8);
    ctx.fill();
    ctx.fillStyle = p.color || '#e5e7eb';
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.75)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(-pw / 2 + 11, -11.5, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = isDuck
      ? '#fb7185'
      : p.roleId === 'pelican'
        ? '#c084fc'
        : p.roleId === 'dodo'
          ? '#fde047'
          : p.roleId === 'detective'
            ? '#34d399'
            : '#f8fafc';
    // Text is centred in the space right of the colour dot (22px left pad, 8px right pad)
    ctx.fillText(label, 7, -7);
    return -22;
  }

  drawBombPill(ctx, leftSec, top) {
    const y = top - 25;
    ctx.fillStyle = leftSec <= 5 ? 'rgba(220, 38, 38, 0.97)' : 'rgba(185, 28, 28, 0.94)';
    ctx.beginPath();
    ctx.roundRect(-34, y, 68, 22, 10);
    ctx.fill();
    ctx.fillStyle = '#fef08a';
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`💣 ${leftSec}s`, 0, y + 15);
    return y;
  }

  wrapBubble(ctx, text) {
    const hit = this.bubbleCache.get(text);
    if (hit) return hit;
    const maxLinePx = 228;
    const lines = [];
    let cur = '';
    for (const ch of text) {
      if (cur && ctx.measureText(cur + ch).width > maxLinePx) {
        lines.push(cur);
        cur = ch;
        if (lines.length === 2) break;
      } else {
        cur += ch;
      }
    }
    if (lines.length < 2 && cur) lines.push(cur);
    else if (lines.length === 2 && cur) lines[1] = `${lines[1].slice(0, -1)}…`;
    const widths = lines.map((l) => ctx.measureText(l).width);
    const entry = { lines, textW: Math.max(...widths) };
    if (this.bubbleCache.size > 64) this.bubbleCache.clear();
    this.bubbleCache.set(text, entry);
    return entry;
  }

  drawSpeechBubble(ctx, text, top, worldX = this.camX) {
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    const { lines, textW } = this.wrapBubble(ctx, text);
    const bw = Math.min(264, textW + 22);
    const bh = lines.length > 1 ? 42 : 26;
    // Slide bubble box inward when speaker is near left/right screen edge while keeping pointer on speaker
    const scale = (this.labelScale || 1) * (this.curZoom || 1);
    const sx = this.viewW / 2 + (worldX - this.camX) * (this.curZoom || 1);
    const halfScreenW = (bw / 2) * scale;
    let shiftPx = 0;
    if (sx + halfScreenW > this.viewW - 14) {
      shiftPx = (this.viewW - 14 - (sx + halfScreenW)) / scale;
    } else if (sx - halfScreenW < 14) {
      shiftPx = (14 - (sx - halfScreenW)) / scale;
    }
    shiftPx = Math.max(-bw / 2 + 16, Math.min(bw / 2 - 16, shiftPx));
    const bx = -bw / 2 + shiftPx;
    const by = top - 8 - bh;
    ctx.fillStyle = 'rgba(255, 251, 235, 0.97)';
    ctx.strokeStyle = '#d97706';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 11);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-5, by + bh);
    ctx.lineTo(5, by + bh);
    ctx.lineTo(0, by + bh + 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#1c1917';
    lines.forEach((ln, idx) => {
      ctx.fillText(ln, shiftPx, by + 17 + idx * 16);
    });
  }

  drawHat(ctx, hat, hx, hy) {
    ctx.save();
    ctx.translate(hx, hy);
    ctx.strokeStyle = '#1c1614';
    ctx.lineWidth = 2.2;
    if (hat === 'tophat') {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(-13, -2, 26, 5);
      ctx.fillRect(-9, -17, 18, 16);
      ctx.fillStyle = '#dc2626';
      ctx.fillRect(-9, -6, 18, 3.5);
    } else if (hat === 'crown') {
      ctx.fillStyle = '#facc15';
      ctx.beginPath();
      ctx.moveTo(-11, 2);
      ctx.lineTo(-11, -11);
      ctx.lineTo(-4, -4);
      ctx.lineTo(0, -13);
      ctx.lineTo(4, -4);
      ctx.lineTo(11, -11);
      ctx.lineTo(11, 2);
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
    } else if (hat === 'detective') {
      ctx.fillStyle = '#92400e';
      ctx.beginPath();
      ctx.ellipse(0, 0, 16, 4.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      ctx.beginPath();
      ctx.arc(0, 0, 10.5, Math.PI, 0);
      ctx.fill();
      ctx.stroke();
    } else if (hat === 'beret') {
      ctx.fillStyle = '#9333ea';
      ctx.beginPath();
      ctx.ellipse(0, -3, 14, 6.5, -0.15, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (hat === 'bow') {
      ctx.fillStyle = '#ec4899';
      ctx.beginPath();
      ctx.ellipse(-6.5, -2, 6.5, 4.5, -0.3, 0, Math.PI * 2);
      ctx.ellipse(6.5, -2, 6.5, 4.5, 0.3, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
    } else if (hat === 'visor') {
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.roundRect(-11, -5, 22, 7, 3);
      ctx.fill();
      ctx.stroke();
    } else {
      ctx.fillStyle = '#dc2626';
      ctx.beginPath();
      ctx.arc(0, 0, 10.5, Math.PI, 0);
      ctx.fill();
      ctx.fillRect(0, -3, 14, 4);
      ctx.stroke();
    }
    ctx.restore();
  }

  syncMinimapSize() {
    const cw = this.miniCanvas.clientWidth;
    const ch = this.miniCanvas.clientHeight;
    if (!cw || !ch) return false;
    this.miniCssW = cw;
    this.miniCssH = ch;
    this.miniCanvas.width = Math.round(cw * this.dpr);
    this.miniCanvas.height = Math.round(ch * this.dpr);
    return true;
  }

  // Draw order base → walls → dots → labels, so room names are never buried under walls.
  renderMinimap(state, myTaskIds, closedDoors = []) {
    if (!this.miniCssW && !this.syncMinimapSize()) return;
    const ctx = this.miniCtx;
    const mw = this.miniCssW;
    const mh = this.miniCssH;
    const sx = mw / WORLD_W;
    const sy = mh / WORLD_H;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, mw, mh);
    ctx.fillStyle = 'rgba(20, 15, 22, 0.94)';
    ctx.fillRect(0, 0, mw, mh);
    for (const r of ROOMS) {
      ctx.fillStyle = `${r.accent}2b`;
      for (const z of r.zones || [r]) {
        ctx.fillRect(z.x * sx, z.y * sy, z.w * sx, z.h * sy);
      }
    }

    ctx.fillStyle = '#a89279';
    for (const w of WALLS) {
      ctx.fillRect(w.x * sx, w.y * sy, Math.max(1.5, w.w * sx), Math.max(1.5, w.h * sy));
    }
    ctx.fillStyle = '#ef4444';
    for (const d of closedDoors) {
      ctx.fillRect(d.x * sx, d.y * sy, Math.max(3, d.w * sx), Math.max(3, d.h * sy));
    }

    this.drawMiniDot(ctx, SECURITY_DESK.x * sx, SECURITY_DESK.y * sy, 3.4, '#4ade80');
    for (const t of TASKS) {
      if (myTaskIds.has(t.id)) this.drawMiniDot(ctx, t.x * sx, t.y * sy, 3.6, '#facc15');
    }
    if (state.lightsOut) this.drawMiniDot(ctx, POWER_BOX.x * sx, POWER_BOX.y * sy, 4.6, '#ef4444');

    for (const p of state.players || []) {
      if (!p.alive || !p.visible || p.x < -1000) continue;
      if (!state.omniscient && p.id !== state.selfId) continue;
      ctx.fillStyle = p.color;
      ctx.beginPath();
      ctx.arc(p.x * sx, p.y * sy, p.id === state.selfId ? 4.6 : 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.2;
      ctx.stroke();
    }

    const SHORT_ROOM = {
      星空观象台: '观象台',
      古典图书馆: '图书馆',
      庄园厨房: '厨房',
      玻璃花房: '花房',
      肖像画廊: '画廊',
      红毯宴会厅: '宴会厅',
      雪茄会客厅: '会客厅',
      古堡礼拜堂: '礼拜堂',
      壁炉书房: '书房',
      月光后花园: '后花园',
      幽暗地窖: '地窖',
      配电室: '配电室'
    };
    ctx.font = 'bold 8.5px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.6;
    ctx.strokeStyle = 'rgba(8, 6, 12, 0.94)';
    ctx.fillStyle = 'rgba(241, 245, 249, 0.95)';
    for (const r of ROOMS) {
      const zones = r.zones || [r];
      const mainZ = zones.reduce((best, z) => (z.w * z.h > best.w * best.h ? z : best), zones[0]);
      const lx = Math.max(18, Math.min(mw - 18, (mainZ.x + mainZ.w / 2) * sx));
      const ly = Math.max(10, Math.min(mh - 10, (mainZ.y + mainZ.h / 2) * sy));
      const name = SHORT_ROOM[r.name] || r.name.slice(0, 3);
      ctx.strokeText(name, lx, ly);
      ctx.fillText(name, lx, ly);
    }
  }

  drawMiniDot(ctx, x, y, r, color) {
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
}
