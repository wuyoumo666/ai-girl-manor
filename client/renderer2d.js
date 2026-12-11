import {
  CANDLES,
  CCTV_CAMERAS,
  CRISIS_VALVES,
  DOORS,
  POWER_BOX,
  ROOMS,
  ROUND_TABLE,
  SECURITY_DESK,
  TASKS,
  VENTS,
  WALLS,
  WINDOWS,
  WORLD_H,
  WORLD_W
} from '../shared/manorMap.js';
import {
  BIRDWATCHER_LIGHTS_XRAY_RADIUS,
  BIRDWATCHER_XRAY_RADIUS,
  DUCK_VISION_RADIUS,
  isDuckRole,
  LIGHTS_VISION_RADIUS,
  NORMAL_VISION_RADIUS
} from '../shared/protocol.js';
import { getSkinByColor, ManorAssets } from './assets.js';

const SERVER_TICK_MS = 1000 / 30;
// Interior cover props live in WALLS for collision/LOS, but render as custom furniture instead of structural walls.
const FURNITURE_WALL_IDS = new Set([
  'obs_pillar',
  'lib_shelf',
  'kit_island',
  'gal_wall',
  'lounge_sofa',
  'study_desk',
  'cellar_barrels'
]);
const OPAQUE_WALLS = WALLS.filter((w) => !w.transparent);
const STRUCTURAL_WALLS = WALLS.filter((w) => !FURNITURE_WALL_IDS.has(w.id) && !w.transparent);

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

const BASE_SEGMENTS = OPAQUE_WALLS.flatMap(rectToSegments);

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
  const allRects = closedDoors.length ? [...OPAQUE_WALLS, ...closedDoors] : OPAQUE_WALLS;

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
    this.renderPos = new Map();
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
    this.doorAnim = new Map();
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

    this.drawEstateGrounds(ctx);

    for (const r of ROOMS) {
      this.drawRoomFloor(ctx, r);
      this.drawRoomWatermark(ctx, r);
    }

    this.drawWalls(ctx);
    this.drawGlassWindows(ctx);
    this.drawDoorThresholds(ctx);
    this.drawManorFurniture(ctx);
    this.drawRoundTable(ctx);
    this.drawVents(ctx);
    return c;
  }

  drawGlassWindows(ctx) {
    ctx.save();
    for (const win of WINDOWS) {
      // Subtle floor light spill on both sides of the Gothic glass partition
      const cx = win.x + win.w / 2;
      const cy = win.y + win.h / 2;
      const spillR = Math.max(win.w, win.h) * 0.72;
      const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, spillR);
      g.addColorStop(0, 'rgba(147, 217, 255, 0.16)');
      g.addColorStop(1, 'rgba(147, 217, 255, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(cx, cy, spillR, 0, Math.PI * 2);
      ctx.fill();

      // Stone sill & dark wrought-iron outer frame
      ctx.fillStyle = '#251e27';
      ctx.fillRect(win.x, win.y, win.w, win.h);
      ctx.strokeStyle = '#120d14';
      ctx.lineWidth = 1.6;
      ctx.strokeRect(win.x, win.y, win.w, win.h);

      // Translucent leaded glass core with icy-moonlight sheen
      const pad = 4;
      const gx = win.x + pad;
      const gy = win.y + pad;
      const gw = Math.max(4, win.w - pad * 2);
      const gh = Math.max(4, win.h - pad * 2);
      const glassGrad = win.vertical
        ? ctx.createLinearGradient(gx, gy, gx + gw, gy)
        : ctx.createLinearGradient(gx, gy, gx, gy + gh);
      glassGrad.addColorStop(0, 'rgba(125, 211, 252, 0.34)');
      glassGrad.addColorStop(0.5, 'rgba(224, 242, 254, 0.62)');
      glassGrad.addColorStop(1, 'rgba(96, 165, 250, 0.32)');
      ctx.fillStyle = glassGrad;
      ctx.fillRect(gx, gy, gw, gh);

      // Ornate antique-brass Gothic mullions
      ctx.strokeStyle = 'rgba(212, 174, 106, 0.78)';
      ctx.lineWidth = 1.2;
      ctx.strokeRect(gx, gy, gw, gh);
      if (win.vertical) {
        for (let my = gy + 24; my < gy + gh - 8; my += 24) {
          ctx.beginPath();
          ctx.moveTo(gx, my);
          ctx.lineTo(gx + gw, my);
          ctx.stroke();
        }
        // End stone capitals
        ctx.fillStyle = '#47362b';
        ctx.fillRect(win.x - 2, win.y - 3, win.w + 4, 6);
        ctx.fillRect(win.x - 2, win.y + win.h - 3, win.w + 4, 6);
      } else {
        for (let mx = gx + 24; mx < gx + gw - 8; mx += 24) {
          ctx.beginPath();
          ctx.moveTo(mx, gy);
          ctx.lineTo(mx, gy + gh);
          ctx.stroke();
        }
        // End stone capitals
        ctx.fillStyle = '#47362b';
        ctx.fillRect(win.x - 3, win.y - 2, 6, win.h + 4);
        ctx.fillRect(win.x + win.w - 3, win.y - 2, 6, win.h + 4);
      }
    }
    ctx.restore();
  }

  drawEstateGrounds(ctx) {
    // Deep moonlit Victorian estate grounds (subtle vignette + carved foliage clusters, no noisy dot grid)
    const bg = ctx.createRadialGradient(WORLD_W * 0.5, WORLD_H * 0.5, 320, WORLD_W * 0.5, WORLD_H * 0.5, WORLD_W * 0.72);
    bg.addColorStop(0, '#0d151b');
    bg.addColorStop(1, '#070a0f');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, WORLD_W, WORLD_H);

    // Subtle moonlit estate stone lawn stripes
    ctx.fillStyle = 'rgba(20, 38, 34, 0.2)';
    for (let y = 0; y < WORLD_H; y += 96) {
      ctx.fillRect(0, y, WORLD_W, 48);
    }

    // Soft organic hedge/tree canopy clusters in exterior pockets
    const groves = [
      [680, 140, 74], [760, 195, 58], [620, 210, 52],
      [1760, 120, 62], [1740, 470, 44], [2500, 260, 68],
      [280, 720, 82], [180, 760, 66], [390, 760, 58],
      [220, 1680, 76], [360, 1720, 64], [140, 1740, 54],
      [1620, 1800, 66], [2480, 1680, 70]
    ];
    for (const [gx, gy, gr] of groves) {
      const grad = ctx.createRadialGradient(gx - gr * 0.22, gy - gr * 0.25, gr * 0.1, gx, gy, gr);
      grad.addColorStop(0, 'rgba(34, 64, 52, 0.52)');
      grad.addColorStop(0.65, 'rgba(16, 34, 30, 0.45)');
      grad.addColorStop(1, 'rgba(10, 18, 20, 0)');
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.arc(gx, gy, gr, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawRoomWatermark(ctx, r) {
    const [lx, ly] = r.labelPos || [r.x + r.w / 2, r.y + r.h - 42];
    ctx.save();
    ctx.font = '600 22px "Source Han Serif SC", "Noto Serif SC", "STSong", "SimSun", "Microsoft YaHei", serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const tw = ctx.measureText(r.name).width;
    // Delicate antique-gold hairline flourishes flanking an understated floor engraving
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.22)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(lx - tw / 2 - 26, ly);
    ctx.lineTo(lx - tw / 2 - 10, ly);
    ctx.moveTo(lx + tw / 2 + 10, ly);
    ctx.lineTo(lx + tw / 2 + 26, ly);
    ctx.stroke();

    ctx.shadowColor = 'rgba(6, 4, 10, 0.65)';
    ctx.shadowBlur = 4;
    ctx.shadowOffsetY = 1;
    ctx.fillStyle = 'rgba(238, 214, 166, 0.46)';
    ctx.fillText(r.name, lx, ly);
    ctx.restore();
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
      this.fillWithPattern(ctx, r, 'floor_carpet', '#6c1824');
      ctx.restore();
      // Antique gold double carpet trim + corner diamond inlays
      ctx.strokeStyle = '#c48d44';
      ctx.lineWidth = 4;
      ctx.strokeRect(r.x + 46, r.y + 46, r.w - 92, r.h - 92);
      ctx.strokeStyle = 'rgba(243, 217, 153, 0.38)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(r.x + 58, r.y + 58, r.w - 116, r.h - 116);
    } else if (r.floor === 'tile_check') {
      this.fillWithPattern(ctx, bounds, 'floor_kitchen', '#9c9487');
      ctx.fillStyle = 'rgba(24, 18, 16, 0.16)';
      ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
    } else if (r.floor === 'garden') {
      this.fillWithPattern(ctx, bounds, 'floor_garden', '#1f4529');
      // Moonlit boxwood border beds
      ctx.fillStyle = 'rgba(18, 56, 38, 0.52)';
      ctx.strokeStyle = 'rgba(110, 175, 132, 0.18)';
      ctx.lineWidth = 2;
      if (r.id === 'garden') {
        ctx.fillRect(r.x + 12, r.y + 12, 68, 168);
        ctx.strokeRect(r.x + 12, r.y + 12, 68, 168);
        ctx.fillRect(r.x + r.w - 80, r.y + 12, 68, 168);
        ctx.strokeRect(r.x + r.w - 80, r.y + 12, 68, 168);
        // Moonlit flagstone paths around fountain
        ctx.strokeStyle = 'rgba(203, 213, 225, 0.14)';
        ctx.lineWidth = 34;
        ctx.beginPath();
        ctx.moveTo(960, r.y);
        ctx.lineTo(960, r.y + r.h);
        ctx.moveTo(r.x, 1560);
        ctx.lineTo(r.x + r.w, 1560);
        ctx.stroke();
      } else {
        // Conservatory: glasshouse iron skylight shadows across stone floor
        ctx.strokeStyle = 'rgba(12, 24, 28, 0.34)';
        ctx.lineWidth = 6;
        for (let gx = r.x + 80; gx < r.x + r.w; gx += 110) {
          ctx.beginPath();
          ctx.moveTo(gx, r.y);
          ctx.lineTo(gx, r.y + r.h);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(147, 197, 253, 0.06)';
        ctx.fillRect(r.x + 28, r.y + 28, r.w - 56, r.h - 56);
      }
    } else if (r.floor === 'stone') {
      this.fillWithPattern(ctx, bounds, 'floor_garden', '#2d3748');
      ctx.fillStyle = r.id === 'chapel' ? 'rgba(16, 17, 32, 0.62)' : 'rgba(16, 20, 30, 0.66)';
      ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
      if (r.id === 'chapel') {
        // Sanctuary woven runner leading to stained glass east wall
        ctx.fillStyle = 'rgba(79, 32, 58, 0.44)';
        ctx.fillRect(r.x + 36, r.y + 190, r.w - 72, 82);
        ctx.strokeStyle = 'rgba(232, 201, 140, 0.34)';
        ctx.lineWidth = 2;
        ctx.strokeRect(r.x + 42, r.y + 196, r.w - 84, 70);
      }
    } else if (r.floor === 'metal') {
      // Riveted dark-steel electrical room plates
      ctx.fillStyle = '#1b222e';
      ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
      const tile = 64;
      for (let ty = bounds.y; ty < bounds.y + bounds.h; ty += tile) {
        for (let tx = bounds.x; tx < bounds.x + bounds.w; tx += tile) {
          const alt = (Math.floor((tx - bounds.x) / tile) + Math.floor((ty - bounds.y) / tile)) % 2 === 0;
          ctx.fillStyle = alt ? '#212937' : '#1b222f';
          ctx.fillRect(tx + 1, ty + 1, tile - 2, tile - 2);
          ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
          ctx.fillRect(tx + 5, ty + 5, 2, 2);
          ctx.fillRect(tx + tile - 7, ty + 5, 2, 2);
          ctx.fillRect(tx + 5, ty + tile - 7, 2, 2);
          ctx.fillRect(tx + tile - 7, ty + tile - 7, 2, 2);
        }
      }
      ctx.strokeStyle = 'rgba(10, 14, 22, 0.55)';
      ctx.lineWidth = 1.5;
      for (let x = bounds.x; x <= bounds.x + bounds.w; x += tile) {
        ctx.beginPath();
        ctx.moveTo(x, bounds.y);
        ctx.lineTo(x, bounds.y + bounds.h);
        ctx.stroke();
      }
      for (let y = bounds.y; y <= bounds.y + bounds.h; y += tile) {
        ctx.beginPath();
        ctx.moveTo(bounds.x, y);
        ctx.lineTo(bounds.x + bounds.w, y);
        ctx.stroke();
      }
    } else {
      this.fillWithPattern(ctx, bounds, 'floor_wood', '#5a3b28');
      if (r.floor === 'wood_dark') {
        ctx.fillStyle = 'rgba(18, 10, 8, 0.28)';
        ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
      }
    }

    // Subtle interior room ambient border vignette
    const grad = ctx.createRadialGradient(
      r.x + r.w / 2,
      r.y + r.h / 2,
      Math.min(r.w, r.h) * 0.22,
      r.x + r.w / 2,
      r.y + r.h / 2,
      Math.max(bounds.w, bounds.h) * 0.72
    );
    grad.addColorStop(0, 'rgba(0,0,0,0)');
    grad.addColorStop(1, 'rgba(0,0,0,0.38)');
    ctx.fillStyle = grad;
    ctx.fillRect(bounds.x, bounds.y, bounds.w, bounds.h);
    ctx.restore();
  }

  // Always preserve natural PNG aspect ratio so no prop is ever squashed or stretched.
  drawSpriteFit(ctx, key, cx, cy, maxW, maxH) {
    const img = this.assets.get(key);
    if (!img) return false;
    const nw = img.naturalWidth || img.width || maxW;
    const nh = img.naturalHeight || img.height || maxH;
    const scale = Math.min(maxW / nw, maxH / nh);
    const dw = nw * scale;
    const dh = nh * scale;
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.46)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.drawImage(img, cx - dw / 2, cy - dh / 2, dw, dh);
    ctx.restore();
    return true;
  }

  drawSprite(ctx, key, cx, cy, w, h) {
    return this.drawSpriteFit(ctx, key, cx, cy, w, h);
  }

  drawManorFurniture(ctx) {
    // 1. Observatory: inlaid brass celestial star chart + mahogany astrolabe console (obs_pillar: 200,250 140x42)
    ctx.save();
    const ox = 310;
    const oy = 375;
    const neb = ctx.createRadialGradient(ox, oy, 12, ox, oy, 132);
    neb.addColorStop(0, 'rgba(139, 92, 246, 0.16)');
    neb.addColorStop(0.65, 'rgba(99, 102, 241, 0.06)');
    neb.addColorStop(1, 'rgba(99, 102, 241, 0)');
    ctx.fillStyle = neb;
    ctx.beginPath();
    ctx.arc(ox, oy, 132, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.3)';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.arc(ox, oy, 118, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(ox, oy, 78, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(ox + Math.cos(a) * 108, oy + Math.sin(a) * 108);
      ctx.lineTo(ox + Math.cos(a) * 118, oy + Math.sin(a) * 118);
      ctx.stroke();
    }
    ctx.restore();
    this.drawAstrolabeConsole(ctx, 200, 250, 140, 42);
    this.drawBrassTelescope(ctx, 165, 160);
    this.drawSpriteFit(ctx, 'prop_bookshelf', 330, 152, 86, 98);

    // 2. Library: crimson runner + twin proportional oak bookcases + bespoke island shelf (lib_shelf: 1080,190 240x38)
    ctx.save();
    ctx.fillStyle = 'rgba(110, 24, 42, 0.34)';
    ctx.fillRect(1020, 156, 360, 106);
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(1026, 162, 348, 94);
    ctx.restore();
    this.drawSpriteFit(ctx, 'prop_bookshelf', 1125, 102, 88, 100);
    this.drawSpriteFit(ctx, 'prop_bookshelf', 1245, 102, 88, 100);
    this.drawLibraryIslandShelf(ctx, 1080, 190, 240, 38);

    // 3. Kitchen: proportional hand-painted stove + hand-painted marble chef island (kit_island: 2040,260 190x46)
    this.drawSpriteFit(ctx, 'prop_stove', 2140, 150, 114, 128);
    if (!this.drawSpriteFit(ctx, 'prop_kitchen_island', 2135, 276, 198, 116)) {
      this.drawChefIsland(ctx, 2040, 260, 190, 46);
    }

    // 4. Conservatory: glasshouse sunlit/moonlit lattice shadow grid + fountain + corner planters
    ctx.save();
    ctx.strokeStyle = 'rgba(186, 230, 253, 0.08)';
    ctx.lineWidth = 2;
    for (let gx = 2100; gx <= 2500; gx += 72) {
      ctx.beginPath();
      ctx.moveTo(gx, 560);
      ctx.lineTo(gx - 42, 1000);
      ctx.stroke();
    }
    for (let gy = 600; gy <= 980; gy += 76) {
      ctx.beginPath();
      ctx.moveTo(2080, gy);
      ctx.lineTo(2520, gy - 18);
      ctx.stroke();
    }
    ctx.restore();
    this.drawPlanterBox(ctx, 2115, 620, 52, 42);
    this.drawPlanterBox(ctx, 2465, 600, 52, 42);
    this.drawPlanterBox(ctx, 2465, 950, 52, 42);
    this.drawSpriteFit(ctx, 'prop_fountain', 2300, 780, 132, 132);

    // 5. Gallery: long velvet gallery runner + gilded portrait wall frames + centerpiece partition (gal_wall: 670,640 60x130)
    ctx.save();
    ctx.fillStyle = 'rgba(104, 24, 44, 0.36)';
    ctx.fillRect(625, 365, 150, 895);
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.28)';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(632, 372, 136, 881);
    ctx.restore();
    this.drawGalleryWallPaintings(ctx);
    this.drawGalleryPartition(ctx, 670, 640, 60, 130);

    // 7. Lounge: patterned velvet parlor rug + tufted Chesterfield sofa (lounge_sofa: 1760,740 140x44) + gramophone table
    ctx.save();
    ctx.fillStyle = 'rgba(116, 40, 26, 0.36)';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.38)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(1716, 682, 228, 162, 14);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.16)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(1726, 692, 208, 142, 10);
    ctx.stroke();
    ctx.restore();
    if (!this.drawSpriteFit(ctx, 'prop_sofa', 1830, 756, 158, 94)) {
      this.drawVelvetSofa(ctx, 1760, 740, 140, 44);
    }
    this.drawGramophoneTable(ctx, 1732, 622);

    // 8. Chapel: stained-glass sanctuary light shafts + hand-painted pipe organ + pews
    this.drawChapelDetails(ctx);

    // 8.5 Antique Tea Room (x: 80..540, y: 560..920): celadon-and-amber porcelain parlor rug + tea medallion
    ctx.save();
    ctx.fillStyle = 'rgba(116, 56, 36, 0.30)';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.38)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(126, 616, 368, 248, 16);
    ctx.fill();
    ctx.stroke();
    ctx.strokeStyle = 'rgba(125, 211, 252, 0.2)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(138, 628, 344, 224, 10);
    ctx.stroke();
    // Porcelain-blue & gold round tea carpet medallion in center (walkable)
    ctx.fillStyle = 'rgba(56, 130, 148, 0.16)';
    ctx.beginPath();
    ctx.arc(310, 740, 56, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.42)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
    ctx.strokeStyle = 'rgba(147, 197, 253, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(310, 740, 40, 0, Math.PI * 2);
    ctx.stroke();
    // Delicate ceramic teapot & twin teacups motif at center
    ctx.fillStyle = 'rgba(241, 245, 249, 0.65)';
    ctx.beginPath();
    ctx.arc(310, 740, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(56, 189, 248, 0.45)';
    ctx.beginPath();
    ctx.arc(310, 740, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(241, 245, 249, 0.55)';
    ctx.beginPath();
    ctx.arc(294, 746, 3.6, 0, Math.PI * 2);
    ctx.arc(326, 735, 3.6, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();

    // 9. Study: hand-painted carved Victorian fireplace + mahogany scholar desk + Security Console
    if (!this.drawSpriteFit(ctx, 'prop_fireplace', 120, 1372, 118, 122)) {
      this.drawVictorianFireplace(ctx, 74, 1330, 46, 106);
    }
    if (!this.drawSpriteFit(ctx, 'prop_desk', 265, 1226, 186, 112)) {
      this.drawStudyDesk(ctx, 180, 1210, 170, 46);
    }
    this.drawSpriteFit(ctx, 'prop_security', SECURITY_DESK.x, SECURITY_DESK.y, 128, 124);

    // 10. Garden: moonlit courtyard fountain + wrought-iron garden lampposts
    if (!this.drawSpriteFit(ctx, 'prop_fountain', 960, 1560, 150, 150)) {
      ctx.fillStyle = '#38bdf8';
      ctx.beginPath();
      ctx.arc(960, 1560, 48, 0, Math.PI * 2);
      ctx.fill();
    }
    this.drawGardenLamp(ctx, 710, 1650);
    this.drawGardenLamp(ctx, 1210, 1650);

    // 11. Cellar: oak wine barrels + alchemy table at natural ratio over cellar_barrels (1560,1450 170x48)
    ctx.save();
    ctx.fillStyle = 'rgba(12, 8, 10, 0.44)';
    ctx.beginPath();
    ctx.roundRect(1556, 1456, 178, 48, 10);
    ctx.fill();
    ctx.restore();
    this.drawSpriteFit(ctx, 'prop_cellar', 1645, 1468, 168, 132);

    // 12. Electrical: floor copper conduits + capacitor panel + proportional power breaker panel
    this.drawElectricalConduits(ctx);
    if (!this.drawSpriteFit(ctx, 'prop_powerbox', POWER_BOX.x, POWER_BOX.y, 102, 114)) {
      ctx.fillStyle = '#1e293b';
      ctx.fillRect(POWER_BOX.x - 28, POWER_BOX.y - 24, 56, 48);
    }

    // Ornate standing candelabras at natural ratio (0.63)
    for (const c of CANDLES) {
      this.drawSpriteFit(ctx, 'prop_candle', c.x, c.y, 50, 78);
    }
  }

  drawAstrolabeConsole(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#3d271c';
    ctx.strokeStyle = '#160e0a';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 7);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.fillStyle = '#573928';
    ctx.beginPath();
    ctx.roundRect(x + 4, y + 4, w - 8, h - 10, 4);
    ctx.fill();
    // Parchment star map & brass astrolabe ring on tabletop
    ctx.fillStyle = '#e7d5b0';
    ctx.fillRect(x + 14, y + 8, 52, 22);
    ctx.strokeStyle = '#6b4f35';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.arc(x + 40, y + 19, 7, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = '#e8c98c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(x + w - 34, y + 19, 11, 0, Math.PI * 2);
    ctx.stroke();
    ctx.fillStyle = '#c4a1ff';
    ctx.beginPath();
    ctx.arc(x + w - 34, y + 19, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawBrassTelescope(ctx, x, y) {
    ctx.save();
    ctx.translate(x, y);
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    ctx.beginPath();
    ctx.ellipse(0, 12, 22, 8, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#3b2416';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, 2);
    ctx.lineTo(-14, 14);
    ctx.moveTo(0, 2);
    ctx.lineTo(14, 14);
    ctx.stroke();
    ctx.rotate(-0.42);
    ctx.fillStyle = '#c99748';
    ctx.strokeStyle = '#24160c';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.roundRect(-24, -5, 48, 10, 4);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#93c5fd';
    ctx.fillRect(18, -4, 5, 8);
    ctx.restore();
  }

  drawLibraryIslandShelf(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.52)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    ctx.fillStyle = '#3a2419';
    ctx.strokeStyle = '#140c08';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 5);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Carved mahogany crown molding & leather-bound book spines
    ctx.fillStyle = '#5c3c28';
    ctx.fillRect(x + 4, y + 4, w - 8, 12);
    const spineColors = ['#7f1d1d', '#1e3a5f', '#14532d', '#78350f', '#4c1d95', '#92400e'];
    for (let bx = x + 10, idx = 0; bx < x + w - 14; bx += 11, idx++) {
      ctx.fillStyle = spineColors[idx % spineColors.length];
      ctx.fillRect(bx, y + 18, 9, h - 22);
      ctx.fillStyle = 'rgba(232, 201, 140, 0.45)';
      ctx.fillRect(bx + 1, y + 21, 7, 2);
    }
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.3)';
    ctx.lineWidth = 1;
    ctx.strokeRect(x + 4, y + 4, w - 8, h - 8);
    ctx.restore();
  }

  drawChefIsland(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.48)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#473022';
    ctx.strokeStyle = '#1a110b';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Cream marble worktop
    ctx.fillStyle = '#dcd4c4';
    ctx.beginPath();
    ctx.roundRect(x + 5, y + 4, w - 10, h - 10, 4);
    ctx.fill();
    // Wooden cutting board + copper bowl + silver tray
    ctx.fillStyle = '#a16b3b';
    ctx.beginPath();
    ctx.roundRect(x + 18, y + 10, 46, 22, 4);
    ctx.fill();
    ctx.fillStyle = '#d97706';
    ctx.strokeStyle = '#451a03';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x + 102, y + 21, 11, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#cbd5e1';
    ctx.strokeStyle = '#64748b';
    ctx.beginPath();
    ctx.roundRect(x + 132, y + 10, 40, 22, 5);
    ctx.fill();
    ctx.stroke();
    ctx.restore();
  }

  drawPlanterBox(ctx, cx, cy, w, h) {
    ctx.save();
    ctx.fillStyle = '#3b281d';
    ctx.strokeStyle = '#17100c';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.roundRect(cx - w / 2, cy - h / 2, w, h, 6);
    ctx.fill();
    ctx.stroke();
    for (let i = -1; i <= 1; i++) {
      ctx.fillStyle = i === 0 ? '#2f6f4e' : '#22543d';
      ctx.beginPath();
      ctx.arc(cx + i * 11, cy - 2, 11, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = '#c4b5fd';
    ctx.beginPath();
    ctx.arc(cx - 5, cy - 4, 2.6, 0, Math.PI * 2);
    ctx.arc(cx + 6, cy + 1, 2.4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawGalleryWallPaintings(ctx) {
    // Ornate gilded oil-painting frames along west & east gallery walls showcasing vintage AI-girl portraits!
    const frames = [
      [553, 404, 20, 62, 'ai_deepseek'],
      [553, 522, 20, 62, 'ai_claude'],
      [553, 704, 20, 62, 'ai_gemini'],
      [827, 424, 20, 62, 'ai_gpt'],
      [827, 604, 20, 62, 'ai_kimi'],
      [827, 1072, 20, 62, 'ai_qwen']
    ];
    ctx.save();
    for (const [fx, fy, fw, fh, assetKey] of frames) {
      // Soft gallery picture-lamp glow cast onto floor
      const isWest = fx < 650;
      const gx = isWest ? fx + fw + 16 : fx - 16;
      const gy = fy + fh / 2;
      const lamp = ctx.createRadialGradient(gx, gy, 4, gx, gy, 44);
      lamp.addColorStop(0, 'rgba(246, 212, 138, 0.16)');
      lamp.addColorStop(1, 'rgba(246, 212, 138, 0)');
      ctx.fillStyle = lamp;
      ctx.beginPath();
      ctx.arc(gx, gy, 44, 0, Math.PI * 2);
      ctx.fill();

      // Carved gold frame
      ctx.fillStyle = '#c49345';
      ctx.strokeStyle = '#24150a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(fx, fy, fw, fh, 3);
      ctx.fill();
      ctx.stroke();

      // Inner dark canvas + cropped vintage AI-girl portrait
      const ix = fx + 3;
      const iy = fy + 4;
      const iw = fw - 6;
      const ih = fh - 8;
      ctx.save();
      ctx.beginPath();
      ctx.rect(ix, iy, iw, ih);
      ctx.clip();
      ctx.fillStyle = '#241b2e';
      ctx.fillRect(ix, iy, iw, ih);
      const sprite = this.assets?.get?.(assetKey);
      if (sprite) {
        ctx.drawImage(sprite, ix - 14, iy - 4, iw + 28, ih + 14);
        // Subtle warm antique varnish tint so it reads as an oil painting
        ctx.fillStyle = 'rgba(217, 165, 92, 0.22)';
        ctx.fillRect(ix, iy, iw, ih);
      }
      ctx.restore();
      ctx.strokeStyle = 'rgba(254, 240, 188, 0.45)';
      ctx.lineWidth = 0.8;
      ctx.strokeRect(ix, iy, iw, ih);
    }
    ctx.restore();
  }

  drawGalleryPartition(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.52)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#3c251b';
    ctx.strokeStyle = '#140c08';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Velvet display center + two gilded portrait plaques
    ctx.fillStyle = '#5c1828';
    ctx.fillRect(x + 7, y + 8, w - 14, h - 16);
    ctx.strokeStyle = '#d4a657';
    ctx.lineWidth = 2;
    ctx.strokeRect(x + 11, y + 16, w - 22, 42);
    ctx.strokeRect(x + 11, y + h - 58, w - 22, 42);
    ctx.fillStyle = '#1e192a';
    ctx.fillRect(x + 14, y + 19, w - 28, 36);
    ctx.fillRect(x + 14, y + h - 55, w - 28, 36);
    ctx.restore();
  }

  drawVelvetSofa(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.52)';
    ctx.shadowBlur = 14;
    ctx.shadowOffsetY = 6;
    // Chesterfield dark burgundy sofa
    ctx.fillStyle = '#6c162b';
    ctx.strokeStyle = '#1e0a12';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 10);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Backrest & rolled armrests
    ctx.fillStyle = '#8b1e38';
    ctx.beginPath();
    ctx.roundRect(x + 14, y + 4, w - 28, 15, 6);
    ctx.fill();
    ctx.fillStyle = '#541122';
    ctx.beginPath();
    ctx.roundRect(x + 2, y + 4, 15, h - 8, 6);
    ctx.roundRect(x + w - 17, y + 4, 15, h - 8, 6);
    ctx.fill();
    // Cushion seams & brass tufting buttons
    ctx.strokeStyle = 'rgba(20, 8, 14, 0.55)';
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(x + w / 2, y + 19);
    ctx.lineTo(x + w / 2, y + h - 4);
    ctx.stroke();
    ctx.fillStyle = 'rgba(232, 201, 140, 0.5)';
    for (const bx of [x + 36, x + w / 2, x + w - 36]) {
      ctx.beginPath();
      ctx.arc(bx, y + 11, 2, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawGramophoneTable(ctx, cx, cy) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.42)';
    ctx.shadowBlur = 8;
    ctx.shadowOffsetY = 3;
    ctx.fillStyle = '#4a2e1e';
    ctx.strokeStyle = '#1a0f0a';
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    ctx.arc(cx, cy, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Brass horn & vinyl record
    ctx.fillStyle = '#14121c';
    ctx.beginPath();
    ctx.arc(cx - 3, cy + 2, 10, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#d4a657';
    ctx.beginPath();
    ctx.arc(cx + 7, cy - 5, 8, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#785020';
    ctx.beginPath();
    ctx.arc(cx + 7, cy - 5, 4, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawChapelDetails(ctx) {
    ctx.save();
    // Stained-glass jewel light beams projected from east windows
    const beams = [
      [2520, 1135, 'rgba(99, 102, 241, 0.2)'],
      [2520, 1250, 'rgba(232, 201, 140, 0.16)'],
      [2520, 1365, 'rgba(244, 63, 94, 0.17)']
    ];
    for (const [bx, by, col] of beams) {
      const g = ctx.createRadialGradient(bx - 10, by, 10, bx - 120, by, 195);
      g.addColorStop(0, col);
      g.addColorStop(1, 'rgba(0,0,0,0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.moveTo(bx, by - 36);
      ctx.lineTo(bx - 210, by - 64);
      ctx.lineTo(bx - 210, by + 64);
      ctx.lineTo(bx, by + 36);
      ctx.closePath();
      ctx.fill();
    }
    // Hand-painted Gothic pipe organ tucked against east wall near t_cha_2 (2445, 1370)
    if (!this.drawSpriteFit(ctx, 'prop_organ', 2468, 1352, 106, 136)) {
      ctx.fillStyle = '#3a2419';
      ctx.strokeStyle = '#160d09';
      ctx.lineWidth = 2;
      ctx.fillRect(2498, 1315, 24, 110);
      ctx.strokeRect(2498, 1315, 24, 110);
      ctx.fillStyle = '#d4a657';
      for (let py = 1324; py <= 1412; py += 12) {
        ctx.fillRect(2503, py, 14, 5);
      }
    }
    // Decorative floor-level oak pews in west chapel alcoves (outside walking lanes)
    for (const py of [1095, 1355]) {
      ctx.fillStyle = '#41291d';
      ctx.strokeStyle = '#180f0a';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.roundRect(2125, py, 108, 22, 4);
      ctx.fill();
      ctx.stroke();
      ctx.fillStyle = '#621d2d';
      ctx.fillRect(2131, py + 5, 96, 10);
    }
    ctx.restore();
  }

  drawVictorianFireplace(ctx, x, y, w, h) {
    ctx.save();
    // Carved stone hearth & dark mantle
    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 10;
    ctx.fillStyle = '#47424a';
    ctx.strokeStyle = '#18141c';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x - 2, y, w + 12, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Mahogany mantelpiece
    ctx.fillStyle = '#4a2d1f';
    ctx.fillRect(x, y + 6, w - 6, h - 12);
    // Firebox cavity + iron grate + ember glow
    ctx.fillStyle = '#1a1110';
    ctx.beginPath();
    ctx.roundRect(x + 12, y + 18, w - 12, h - 36, 4);
    ctx.fill();
    const ember = ctx.createRadialGradient(x + 30, y + h / 2, 3, x + 30, y + h / 2, 26);
    ember.addColorStop(0, '#fef08a');
    ember.addColorStop(0.45, '#f97316');
    ember.addColorStop(1, 'rgba(185, 28, 28, 0)');
    ctx.fillStyle = ember;
    ctx.beginPath();
    ctx.arc(x + 30, y + h / 2, 24, 0, Math.PI * 2);
    ctx.fill();
    // Iron hearth grate bars
    ctx.strokeStyle = '#292226';
    ctx.lineWidth = 2;
    for (let gy = y + 26; gy <= y + h - 26; gy += 12) {
      ctx.beginPath();
      ctx.moveTo(x + 22, gy);
      ctx.lineTo(x + 42, gy);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawStudyDesk(ctx, x, y, w, h) {
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 12;
    ctx.shadowOffsetY = 5;
    ctx.fillStyle = '#462a1d';
    ctx.strokeStyle = '#170e09';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 6);
    ctx.fill();
    ctx.stroke();
    ctx.shadowBlur = 0;
    // Forest-green leather desk blotter + parchment + brass banker lamp
    ctx.fillStyle = '#1d4d3a';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.35)';
    ctx.lineWidth = 1;
    ctx.fillRect(x + 34, y + 7, 74, h - 14);
    ctx.strokeRect(x + 34, y + 7, 74, h - 14);
    ctx.fillStyle = '#ede0c4';
    ctx.fillRect(x + 54, y + 12, 30, 20);
    // Brass desk lamp
    ctx.fillStyle = '#d4a657';
    ctx.beginPath();
    ctx.arc(x + w - 26, y + 18, 7, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#34d399';
    ctx.beginPath();
    ctx.roundRect(x + w - 34, y + 13, 16, 8, 3);
    ctx.fill();
    ctx.restore();
  }

  drawGardenLamp(ctx, cx, cy) {
    ctx.save();
    ctx.fillStyle = '#1f2937';
    ctx.strokeStyle = '#0f172a';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fde68a';
    ctx.beginPath();
    ctx.arc(cx, cy, 4.5, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawElectricalConduits(ctx) {
    ctx.save();
    // Insulated copper floor conduits linking capacitor to power panel
    ctx.strokeStyle = '#b45309';
    ctx.lineWidth = 5;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(2030, 1730);
    ctx.lineTo(2175, 1730);
    ctx.lineTo(2220, 1710);
    ctx.lineTo(POWER_BOX.x - 42, POWER_BOX.y);
    ctx.stroke();
    ctx.strokeStyle = '#475569';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(2030, 1742);
    ctx.lineTo(2180, 1742);
    ctx.lineTo(2228, 1722);
    ctx.lineTo(POWER_BOX.x - 42, POWER_BOX.y + 12);
    ctx.stroke();
    // Subtle industrial caution stripe pad under power panel
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.22)';
    ctx.lineWidth = 1.5;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(POWER_BOX.x - 56, POWER_BOX.y - 62, 112, 124);
    ctx.setLineDash([]);
    ctx.restore();
  }

  drawDoorThresholds(ctx) {
    ctx.save();
    for (const d of DOORS) {
      // Carved manor stone threshold with inlaid brass runner strip + overhead arch shadow
      ctx.fillStyle = 'rgba(18, 13, 16, 0.56)';
      ctx.fillRect(d.x - 2, d.y - 2, d.w + 4, d.h + 4);
      const stoneGrad = d.vertical
        ? ctx.createLinearGradient(d.x, d.y, d.x + d.w, d.y)
        : ctx.createLinearGradient(d.x, d.y, d.x, d.y + d.h);
      stoneGrad.addColorStop(0, '#3a302d');
      stoneGrad.addColorStop(0.5, '#54463e');
      stoneGrad.addColorStop(1, '#312725');
      ctx.fillStyle = stoneGrad;
      ctx.fillRect(d.x + 1, d.y + 1, d.w - 2, d.h - 2);

      // Subtle sliding-track groove & antique brass border
      ctx.strokeStyle = 'rgba(232, 201, 140, 0.3)';
      ctx.lineWidth = 1;
      ctx.strokeRect(d.x + 2, d.y + 2, d.w - 4, d.h - 4);
      ctx.strokeStyle = 'rgba(12, 8, 10, 0.65)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      if (d.vertical) {
        ctx.moveTo(d.x + d.w / 2, d.y + 4);
        ctx.lineTo(d.x + d.w / 2, d.y + d.h - 4);
      } else {
        ctx.moveTo(d.x + 4, d.y + d.h / 2);
        ctx.lineTo(d.x + d.w - 4, d.y + d.h / 2);
      }
      ctx.stroke();

      // Sculpted walnut & bronze doorway pilasters (flanking jamb piers)
      const drawPilaster = (px, py, pw, ph) => {
        ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
        ctx.fillRect(px + 2, py + 3, pw, ph);
        ctx.fillStyle = '#3d251b';
        ctx.strokeStyle = '#140c09';
        ctx.lineWidth = 1.6;
        ctx.beginPath();
        ctx.roundRect(px, py, pw, ph, 2.5);
        ctx.fill();
        ctx.stroke();
        // Raised brass capital inset
        ctx.fillStyle = '#c89e5c';
        ctx.fillRect(px + 3, py + 3, Math.max(4, pw - 6), Math.max(3, ph - 6));
        ctx.fillStyle = '#563626';
        ctx.fillRect(px + 5, py + 5, Math.max(2, pw - 10), Math.max(2, ph - 10));
      };
      if (d.vertical) {
        drawPilaster(d.x - 5, d.y - 7, d.w + 10, 14);
        drawPilaster(d.x - 5, d.y + d.h - 7, d.w + 10, 14);
      } else {
        drawPilaster(d.x - 7, d.y - 5, 14, d.h + 10);
        drawPilaster(d.x + d.w - 7, d.y - 5, 14, d.h + 10);
      }
    }
    ctx.restore();
  }

  drawRoundTable(ctx) {
    const { x, y, radius } = ROUND_TABLE;
    if (this.drawSpriteFit(ctx, 'round_table', x, y, 298, 298)) return;
    ctx.save();
    ctx.fillStyle = '#7c2d12';
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  drawVents(ctx) {
    for (const v of VENTS) {
      if (this.drawSpriteFit(ctx, 'prop_vent', v.x, v.y, 62, 62)) continue;
      ctx.fillStyle = '#1f2937';
      ctx.fillRect(v.x - 24, v.y - 18, 48, 36);
    }
  }

  drawWalls(ctx) {
    ctx.save();
    // Pass 1: grounded architectural wall shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.48)';
    for (const w of STRUCTURAL_WALLS) {
      ctx.fillRect(w.x + 3, w.y + 7, w.w, w.h);
    }
    // Pass 2: layered manor masonry / dark mahogany wainscoting walls
    for (const w of STRUCTURAL_WALLS) {
      ctx.fillStyle = '#261a15';
      ctx.fillRect(w.x, w.y, w.w, w.h);

      // Raised bevel cap
      ctx.fillStyle = '#473327';
      ctx.fillRect(w.x + 2, w.y + 2, Math.max(2, w.w - 4), Math.max(2, w.h - 7));

      // Top highlight edge
      ctx.fillStyle = 'rgba(232, 201, 140, 0.14)';
      ctx.fillRect(w.x + 2, w.y + 2, Math.max(2, w.w - 4), 2);

      // Subtle architectural joint seams along long walls
      ctx.strokeStyle = 'rgba(18, 11, 8, 0.45)';
      ctx.lineWidth = 1;
      if (w.w >= w.h && w.w > 64) {
        for (let sx = w.x + 48; sx < w.x + w.w - 16; sx += 48) {
          ctx.beginPath();
          ctx.moveTo(sx, w.y + 2);
          ctx.lineTo(sx, w.y + w.h - 3);
          ctx.stroke();
        }
      } else if (w.h > w.w && w.h > 64) {
        for (let sy = w.y + 48; sy < w.y + w.h - 16; sy += 48) {
          ctx.beginPath();
          ctx.moveTo(w.x + 2, sy);
          ctx.lineTo(w.x + w.w - 3, sy);
          ctx.stroke();
        }
      }

      ctx.strokeStyle = '#150d0a';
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
      const rp = this.renderPos.get(p.id);
      if (!rp || Math.hypot(p.x - rp.x, p.y - rp.y) > 165) {
        this.renderPos.set(p.id, { x: p.x, y: p.y });
      }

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
      for (const id of this.renderPos.keys()) if (!this.currPos.has(id)) this.renderPos.delete(id);
    }
  }

  stepSmoothPositions(dtSec) {
    // Frame-rate-independent exponential smoothing eliminates 60ms snapshot sawtooth stops!
    const alpha = 1 - Math.exp(-18 * dtSec);
    for (const [id, target] of this.currPos.entries()) {
      const rp = this.renderPos.get(id);
      if (!rp) {
        this.renderPos.set(id, { x: target.x, y: target.y });
        continue;
      }
      const dx = target.x - rp.x;
      const dy = target.y - rp.y;
      if (dx * dx + dy * dy < 0.04) {
        rp.x = target.x;
        rp.y = target.y;
      } else {
        rp.x += dx * alpha;
        rp.y += dy * alpha;
      }
    }
  }

  getInterp(id, fallback, _now) {
    const rp = this.renderPos.get(id);
    if (rp) return { x: rp.x, y: rp.y };
    const cur = this.currPos.get(id);
    return cur || fallback;
  }

  render(state, now) {
    const dtSec = Math.min(0.05, Math.max(0.001, (now - this.lastRenderAt) / 1000));
    this.lastRenderAt = now;
    this._frameDt = dtSec;
    this.stepSmoothPositions(dtSec);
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

    // 2. Living double-leaf mahogany manor doors (smooth proximity swing + slammed lock bolts)
    const closedDoors = state.closedDoors || [];
    const drawPlayers = (state.players || [])
      .filter((p) => p.visible && p.x > -1000 && (p.alive || godView))
      .map((p) => ({ p, pos: this.getInterp(p.id, p, now) }))
      .sort((a, b) => a.pos.y - b.pos.y);
    this.drawManorDoors(ctx, closedDoors, drawPlayers, now);

    // 3. Interactive station beacons (Tasks, Power, Crisis Valves, Security Desk, Vents, CCTV Nodes)
    const myTaskIds = new Set((state.me?.tasks || []).filter((t) => !t.done).map((t) => t.id));
    this.drawInteractiveBeacons(ctx, state, myTaskIds, now, godView);

    // 4. Fallen AI girls (greyed portrait + ghost wisp)
    for (const b of state.bodies || []) {
      this.drawFallenBody(ctx, b, now);
    }

    // 5. Hand-painted animated Goose/Duck characters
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
      this.drawDynamicShadowOverlay(
        pos.x,
        pos.y,
        visRadius,
        zoom,
        state.lightsOut,
        closedDoors,
        state.me?.roleId === 'birdwatcher'
      );
    }

    // 7.2 Soft amber fire vignette during active Fire Crisis
    if (state.fireCrisis) {
      const fp = 0.14 + Math.abs(Math.sin(now * 0.008)) * 0.16;
      const gFire = ctx.createRadialGradient(w / 2, h / 2, Math.min(w, h) * 0.34, w / 2, h / 2, Math.max(w, h) * 0.7);
      gFire.addColorStop(0, 'rgba(0,0,0,0)');
      gFire.addColorStop(1, `rgba(220, 38, 38, ${fp})`);
      ctx.save();
      ctx.fillStyle = gFire;
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }

    // 7.5 Overhead speech bubbles drawn ABOVE fog-of-war shadow so bubbles are never darkened at vision edges!
    // Anti-overlap stagger: when several players talk in the same crowded room, stack colliding bubbles cleanly upward.
    const speakingPlayers = drawPlayers
      .filter(({ p }) => p.bubbleText)
      .sort((a, b) => a.pos.y - b.pos.y);
    if (speakingPlayers.length) {
      ctx.save();
      ctx.translate(w / 2 + shakeX, h / 2 + shakeY);
      ctx.scale(zoom, zoom);
      ctx.translate(-this.camX, -this.camY);
      const placed = [];
      for (const { p, pos } of speakingPlayers) {
        let baseTop = p.bombLeftSec > 0 && p.alive ? -46 : -24;
        const anchorY = pos.y - 82;
        let bubbleY = anchorY + baseTop * this.labelScale;
        for (let pass = 0; pass < 4; pass++) {
          const hit = placed.some(
            (b) => Math.abs(pos.x - b.x) < 155 * this.labelScale && Math.abs(bubbleY - b.y) < 40 * this.labelScale
          );
          if (!hit) break;
          baseTop -= 42;
          bubbleY = anchorY + baseTop * this.labelScale;
        }
        placed.push({ x: pos.x, y: bubbleY });
        ctx.save();
        ctx.translate(pos.x, anchorY);
        ctx.scale(this.labelScale, this.labelScale);
        this.drawSpeechBubble(ctx, p.bubbleText, baseTop, pos.x, Boolean(p.bubbleSecret));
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
      const rawT = (now - rg.born) / rg.life;
      if (rawT < 0) continue;
      const ease = 1 - Math.pow(1 - rawT, 3);
      const r = rg.r0 + (rg.r1 - rg.r0) * ease;
      const alpha = Math.max(0, (1 - rawT) * (1 - rawT * 0.25));
      ctx.save();
      ctx.globalCompositeOperation = 'lighter';
      ctx.strokeStyle = rg.color;
      ctx.globalAlpha = alpha * 0.32;
      ctx.lineWidth = Math.max(2, 10 * (1 - ease * 0.65));
      ctx.beginPath();
      ctx.arc(rg.x, rg.y, r, 0, Math.PI * 2);
      ctx.stroke();
      ctx.globalAlpha = alpha * 0.85;
      ctx.lineWidth = Math.max(1, 2.4 * (1 - ease * 0.5));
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
      const lifeRatio = Math.min(1, (now - pt.born) / pt.life);
      const a = Math.max(0, 1 - lifeRatio * lifeRatio);
      const gravity = pt.kind === 'spark' ? 30 : 120;
      const px = pt.x + pt.vx * t * (1 - t * 0.35);
      const py = pt.y + pt.vy * t + gravity * t * t;
      ctx.save();
      ctx.globalAlpha = a;
      if (pt.kind === 'spark') {
        this.drawSparkStreak(ctx, pt, px, py);
      } else if (pt.kind === 'star') {
        ctx.translate(px, py);
        ctx.rotate(pt.rot + pt.vrot * t);
        this.drawStarShard(ctx, pt.size * (1 - lifeRatio * 0.25), pt.color);
      } else {
        // Soft glowing ember/wisp orb instead of harsh black-stroked ovals
        const r = Math.max(1.5, pt.size * (0.85 - lifeRatio * 0.45));
        ctx.globalCompositeOperation = 'lighter';
        const g = ctx.createRadialGradient(px, py, 0, px, py, r * 1.9);
        g.addColorStop(0, pt.color);
        g.addColorStop(0.55, pt.color);
        g.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = g;
        ctx.beginPath();
        ctx.arc(px, py, r * 1.9, 0, Math.PI * 2);
        ctx.fill();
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
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    if (lightsOut) {
      // Dim crimson emergency pulse at electrical breaker during blackout
      const ep = 0.22 + Math.abs(Math.sin(now * 0.008)) * 0.22;
      const eg = ctx.createRadialGradient(POWER_BOX.x, POWER_BOX.y, 6, POWER_BOX.x, POWER_BOX.y, 130);
      eg.addColorStop(0, `rgba(244, 63, 94, ${ep})`);
      eg.addColorStop(1, 'rgba(244, 63, 94, 0)');
      ctx.fillStyle = eg;
      ctx.beginPath();
      ctx.arc(POWER_BOX.x, POWER_BOX.y, 130, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
      return;
    }

    // Flickering candelabra pools
    for (let i = 0; i < CANDLES.length; i++) {
      const c = CANDLES[i];
      const flick = 1 + Math.sin(now * 0.011 + i * 2.1) * 0.07;
      const r = 135 * flick;
      const g = ctx.createRadialGradient(c.x, c.y - 16, 4, c.x, c.y - 16, r);
      g.addColorStop(0, 'rgba(253, 198, 128, 0.3)');
      g.addColorStop(0.42, 'rgba(234, 152, 58, 0.12)');
      g.addColorStop(1, 'rgba(234, 152, 58, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(c.x, c.y - 16, r, 0, Math.PI * 2);
      ctx.fill();
    }

    // Study fireplace warm dancing firelight
    const fireFlick = 1 + Math.sin(now * 0.015) * 0.1 + Math.sin(now * 0.027) * 0.05;
    const fg = ctx.createRadialGradient(112, 1383, 8, 130, 1383, 210 * fireFlick);
    fg.addColorStop(0, 'rgba(251, 146, 60, 0.34)');
    fg.addColorStop(0.45, 'rgba(234, 88, 12, 0.14)');
    fg.addColorStop(1, 'rgba(234, 88, 12, 0)');
    ctx.fillStyle = fg;
    ctx.beginPath();
    ctx.arc(130, 1383, 210 * fireFlick, 0, Math.PI * 2);
    ctx.fill();

    // Kitchen stove simmer glow
    const sg = ctx.createRadialGradient(2140, 168, 6, 2140, 168, 125 * (1 + Math.sin(now * 0.012) * 0.06));
    sg.addColorStop(0, 'rgba(251, 146, 60, 0.24)');
    sg.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = sg;
    ctx.beginPath();
    ctx.arc(2140, 168, 132, 0, Math.PI * 2);
    ctx.fill();

    // Retro CRT emerald spill around Security Console
    const cg = ctx.createRadialGradient(SECURITY_DESK.x, SECURITY_DESK.y - 10, 6, SECURITY_DESK.x, SECURITY_DESK.y, 120);
    cg.addColorStop(0, 'rgba(52, 211, 153, 0.2)');
    cg.addColorStop(1, 'rgba(52, 211, 153, 0)');
    ctx.fillStyle = cg;
    ctx.beginPath();
    ctx.arc(SECURITY_DESK.x, SECURITY_DESK.y, 120, 0, Math.PI * 2);
    ctx.fill();

    // Garden lampposts & moonlit fountain water shimmer
    for (const [lx, ly] of [[710, 1650], [1210, 1650]]) {
      const lg = ctx.createRadialGradient(lx, ly, 4, lx, ly, 110);
      lg.addColorStop(0, 'rgba(253, 224, 148, 0.24)');
      lg.addColorStop(1, 'rgba(253, 224, 148, 0)');
      ctx.fillStyle = lg;
      ctx.beginPath();
      ctx.arc(lx, ly, 110, 0, Math.PI * 2);
      ctx.fill();
    }

    // Room signature atmospheric lighting (automatically turns off during blackout for dramatic contrast!)
    // A. Chapel stained-glass rose-window floor projections (violet / amber / cobalt)
    const chapelShafts = [
      [2195, 1175, 92, 'rgba(167, 139, 250, 0.14)'],
      [2305, 1235, 104, 'rgba(251, 191, 36, 0.12)'],
      [2410, 1295, 90, 'rgba(96, 165, 250, 0.13)']
    ];
    for (const [sx, sy, sr, col] of chapelShafts) {
      const cg = ctx.createRadialGradient(sx, sy, 8, sx, sy, sr);
      cg.addColorStop(0, col);
      cg.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = cg;
      ctx.beginPath();
      ctx.ellipse(sx, sy, sr, sr * 0.56, -0.35, 0, Math.PI * 2);
      ctx.fill();
    }

    // B. Observatory deep-indigo celestial dome skylight glow
    const obsGlow = ctx.createRadialGradient(310, 330, 14, 310, 330, 145);
    obsGlow.addColorStop(0, 'rgba(129, 140, 248, 0.16)');
    obsGlow.addColorStop(0.6, 'rgba(99, 102, 241, 0.06)');
    obsGlow.addColorStop(1, 'rgba(99, 102, 241, 0)');
    ctx.fillStyle = obsGlow;
    ctx.beginPath();
    ctx.arc(310, 330, 145, 0, Math.PI * 2);
    ctx.fill();

    // C. Cellar flickering wall-torch amber pool
    const cellarTorch = 1 + Math.sin(now * 0.017) * 0.08;
    const ctg = ctx.createRadialGradient(1420, 1265, 6, 1420, 1265, 135 * cellarTorch);
    ctg.addColorStop(0, 'rgba(251, 146, 60, 0.24)');
    ctg.addColorStop(1, 'rgba(251, 146, 60, 0)');
    ctx.fillStyle = ctg;
    ctx.beginPath();
    ctx.arc(1420, 1265, 135 * cellarTorch, 0, Math.PI * 2);
    ctx.fill();

    // D. Antique Tea Room gently rising tea steam wisps
    for (let i = 0; i < 3; i++) {
      const st = (now * 0.00038 + i * 0.33) % 1;
      const sx = 310 + Math.sin(st * 4.5 + i * 2.2) * 8;
      const sy = 736 - st * 34;
      const sa = Math.sin(st * Math.PI) * 0.18;
      const sg2 = ctx.createRadialGradient(sx, sy, 0, sx, sy, 10 + st * 8);
      sg2.addColorStop(0, `rgba(241, 245, 249, ${sa})`);
      sg2.addColorStop(1, 'rgba(241, 245, 249, 0)');
      ctx.fillStyle = sg2;
      ctx.beginPath();
      ctx.arc(sx, sy, 10 + st * 8, 0, Math.PI * 2);
      ctx.fill();
    }

    // E. Conservatory & Moonlit Garden drifting fireflies
    const fireflyZones = [
      [2260, 740, 120, 95],
      [2380, 860, 90, 80],
      [810, 1520, 140, 90],
      [1110, 1580, 130, 85]
    ];
    for (let i = 0; i < fireflyZones.length; i++) {
      const [bx, by, rx, ry] = fireflyZones[i];
      for (let k = 0; k < 2; k++) {
        const seed = i * 3.1 + k * 1.7;
        const fx = bx + Math.sin(now * 0.0007 + seed) * rx * 0.65;
        const fy = by + Math.cos(now * 0.0009 + seed * 1.4) * ry * 0.55;
        const fa = 0.25 + 0.45 * Math.max(0, Math.sin(now * 0.0032 + seed * 2.3));
        const fg2 = ctx.createRadialGradient(fx, fy, 0, fx, fy, 9);
        fg2.addColorStop(0, `rgba(236, 253, 245, ${fa})`);
        fg2.addColorStop(0.5, `rgba(110, 231, 183, ${fa * 0.55})`);
        fg2.addColorStop(1, 'rgba(110, 231, 183, 0)');
        ctx.fillStyle = fg2;
        ctx.beginPath();
        ctx.arc(fx, fy, 9, 0, Math.PI * 2);
        ctx.fill();
      }
    }

    const ripple = (now * 0.025) % 28;
    ctx.globalCompositeOperation = 'source-over';
    ctx.strokeStyle = `rgba(165, 243, 252, ${Math.max(0, 0.26 * (1 - ripple / 28))})`;
    ctx.lineWidth = 1.6;
    for (const [fx, fy] of [[960, 1560], [2300, 780]]) {
      ctx.beginPath();
      ctx.arc(fx, fy, 18 + ripple, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }

  drawPocketDoorLeaf(ctx, x, y, w, h, vertical, isFirstHalf, locked) {
    if (w < 2 || h < 2) return;
    ctx.save();
    // Grounded architectural drop shadow
    ctx.fillStyle = 'rgba(0, 0, 0, 0.44)';
    ctx.fillRect(x + 2, y + 4, w, h + 1);

    // Rich carved mahogany panel gradient (3/4 perspective bevel)
    const grad = vertical
      ? ctx.createLinearGradient(x, y, x + w, y)
      : ctx.createLinearGradient(x, y, x, y + h);
    if (locked) {
      grad.addColorStop(0, '#5a221e');
      grad.addColorStop(0.5, '#431817');
      grad.addColorStop(1, '#2b0f10');
    } else {
      grad.addColorStop(0, '#6a3c29');
      grad.addColorStop(0.45, '#4e2a1d');
      grad.addColorStop(1, '#331a12');
    }
    ctx.fillStyle = grad;
    ctx.strokeStyle = '#170d0a';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, 2.5);
    ctx.fill();
    ctx.stroke();

    // Recessed gold filigree molding inside the leaf when visible enough
    const innerPad = 3.5;
    if (w > 12 && h > 12) {
      ctx.strokeStyle = locked ? 'rgba(251, 146, 160, 0.42)' : 'rgba(232, 201, 140, 0.36)';
      ctx.lineWidth = 1;
      ctx.strokeRect(x + innerPad, y + innerPad, w - innerPad * 2, h - innerPad * 2);
    }

    // Antique brass meeting-edge molding + door pull ring
    ctx.fillStyle = locked ? '#e8b474' : '#d4ae6a';
    if (vertical) {
      const edgeY = isFirstHalf ? y + h - 3.5 : y + 1.5;
      ctx.fillRect(x + 2, edgeY, w - 4, 2);
      if (h > 14) {
        const ringY = isFirstHalf ? y + h - 9 : y + 9;
        ctx.strokeStyle = '#f3d99d';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(x + w / 2, ringY, 3, 0, Math.PI * 2);
        ctx.stroke();
      }
    } else {
      const edgeX = isFirstHalf ? x + w - 3.5 : x + 1.5;
      ctx.fillRect(edgeX, y + 2, 2, h - 4);
      if (w > 14) {
        const ringX = isFirstHalf ? x + w - 10 : x + 10;
        ctx.strokeStyle = '#f3d99d';
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.arc(ringX, y + h / 2, 3.2, 0, Math.PI * 2);
        ctx.stroke();
      }
    }
    ctx.restore();
  }

  drawManorDoors(ctx, closedDoors, drawPlayers, now) {
    const lockedById = new Map(closedDoors.map((d) => [d.id, d]));
    const dt = Math.min(0.1, Math.max(0.008, (now - (this._lastDoorAnimAt || now)) / 1000));
    this._lastDoorAnimAt = now;

    for (const d of DOORS) {
      const lockedInfo = lockedById.get(d.id);
      const cx = d.x + d.w / 2;
      const cy = d.y + d.h / 2;
      const nearby =
        !lockedInfo &&
        drawPlayers.some(({ p, pos }) => p.alive && Math.hypot(pos.x - cx, pos.y - cy) <= 105);
      // Pocket-sliding double doors: 0 = slammed shut, 0.78 = tucked cleanly in jambs at rest, 0.96 = wide open for passerby
      const targetOpen = lockedInfo ? 0 : nearby ? 0.96 : 0.78;
      const prev = this.doorAnim.get(d.id) ?? targetOpen;
      const speed = lockedInfo ? 15 : 8.5;
      const openFrac = prev + (targetOpen - prev) * Math.min(1, dt * speed);
      this.doorAnim.set(d.id, Math.abs(targetOpen - openFrac) < 0.006 ? targetOpen : openFrac);

      // Subtle warm golden doorway welcome sheen when someone passes through an unlocked doorway
      if (nearby) {
        ctx.save();
        const wg = ctx.createRadialGradient(cx, cy, 4, cx, cy, 52);
        wg.addColorStop(0, 'rgba(246, 218, 152, 0.16)');
        wg.addColorStop(1, 'rgba(246, 218, 152, 0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.arc(cx, cy, 52, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }

      const halfSpan = (d.vertical ? d.h : d.w) / 2;
      const visibleLen = Math.max(4, halfSpan * (1 - openFrac * 0.84));
      if (d.vertical) {
        const thick = d.w - 4;
        const lx = d.x + 2;
        this.drawPocketDoorLeaf(ctx, lx, d.y + 1, thick, visibleLen, true, true, Boolean(lockedInfo));
        this.drawPocketDoorLeaf(ctx, lx, d.y + d.h - 1 - visibleLen, thick, visibleLen, true, false, Boolean(lockedInfo));
      } else {
        // Horizontal doors show rich 3/4 vertical face thickness
        const thick = d.h + 4;
        const ly = d.y - 2;
        this.drawPocketDoorLeaf(ctx, d.x + 1, ly, visibleLen, thick, false, true, Boolean(lockedInfo));
        this.drawPocketDoorLeaf(ctx, d.x + d.w - 1 - visibleLen, ly, visibleLen, thick, false, false, Boolean(lockedInfo));
      }

      if (lockedInfo) {
        const pulse = 0.55 + Math.sin(now * 0.008) * 0.25;
        ctx.save();
        // Soft crimson seal halo along the bolted seam
        const sealGlow = ctx.createRadialGradient(cx, cy, 4, cx, cy, 42);
        sealGlow.addColorStop(0, `rgba(225, 29, 72, ${0.28 + pulse * 0.16})`);
        sealGlow.addColorStop(1, 'rgba(225, 29, 72, 0)');
        ctx.fillStyle = sealGlow;
        ctx.beginPath();
        ctx.arc(cx, cy, 42, 0, Math.PI * 2);
        ctx.fill();

        // Heavy wrought-iron locking crossbar across the center seam
        ctx.fillStyle = '#271a1d';
        ctx.strokeStyle = '#c89e5c';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        if (d.vertical) {
          ctx.roundRect(cx - 5, cy - 24, 10, 48, 3);
        } else {
          ctx.roundRect(cx - 24, cy - 5, 48, 10, 3);
        }
        ctx.fill();
        ctx.stroke();

        // Refined bronze padlock countdown emblem (replaces bulky black pill)
        ctx.strokeStyle = '#e8c98c';
        ctx.lineWidth = 2.2;
        ctx.beginPath();
        ctx.arc(cx, cy - 8, 6.5, Math.PI, 0);
        ctx.stroke();
        ctx.fillStyle = '#241418';
        ctx.strokeStyle = `rgba(244, 63, 94, ${0.65 + pulse * 0.25})`;
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.roundRect(cx - 14, cy - 7, 28, 20, 5);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = '#fde68a';
        ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(`${lockedInfo.leftSec}s`, cx, cy + 3.5);
        ctx.restore();
      }
    }
  }

  drawInteractiveBeacons(ctx, state, myTaskIds, now, godView) {
    const breath = 0.5 + 0.5 * Math.sin(now * 0.0038);

    // 1. Task stations: soft candle-gold ground light pool + gentle expanding ripple (no harsh wireframe circles)
    for (const t of TASKS) {
      const isMine = myTaskIds.has(t.id);
      if (!isMine && !godView) continue;
      ctx.save();
      if (isMine) {
        const pool = ctx.createRadialGradient(t.x, t.y + 4, 4, t.x, t.y + 4, 42);
        pool.addColorStop(0, `rgba(246, 218, 152, ${0.14 + breath * 0.1})`);
        pool.addColorStop(0.62, `rgba(232, 201, 140, ${0.05 + breath * 0.04})`);
        pool.addColorStop(1, 'rgba(232, 201, 140, 0)');
        ctx.fillStyle = pool;
        ctx.beginPath();
        ctx.ellipse(t.x, t.y + 6, 42, 24, 0, 0, Math.PI * 2);
        ctx.fill();

        const wave = ((now * 0.00055 + t.x * 0.003) % 1);
        const rX = 20 + wave * 24;
        const rY = 11 + wave * 13;
        ctx.strokeStyle = `rgba(246, 224, 168, ${(1 - wave) * 0.46})`;
        ctx.lineWidth = 1.4;
        ctx.beginPath();
        ctx.ellipse(t.x, t.y + 6, rX, rY, 0, 0, Math.PI * 2);
        ctx.stroke();

        // Subtle warm dust motes drifting up
        for (let i = 0; i < 2; i++) {
          const mt = (now * 0.00042 + i * 0.5 + t.y * 0.002) % 1;
          const mx = t.x + Math.sin(mt * 5 + i * 3) * 14;
          const my = t.y + 8 - mt * 34;
          ctx.fillStyle = `rgba(254, 240, 178, ${Math.sin(mt * Math.PI) * 0.58})`;
          ctx.beginPath();
          ctx.arc(mx, my, 1.7, 0, Math.PI * 2);
          ctx.fill();
        }
        this.drawTaskLabel(ctx, t);
      } else {
        ctx.strokeStyle = 'rgba(148, 163, 184, 0.22)';
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        ctx.ellipse(t.x, t.y + 4, 22, 13, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 2. Security Desk: subtle CRT emerald floor reflection + neat plaque (no raw green wireframe circle)
    ctx.save();
    const secGlow = ctx.createRadialGradient(
      SECURITY_DESK.x,
      SECURITY_DESK.y + 10,
      8,
      SECURITY_DESK.x,
      SECURITY_DESK.y + 10,
      58
    );
    secGlow.addColorStop(0, `rgba(52, 211, 153, ${0.14 + breath * 0.08})`);
    secGlow.addColorStop(0.65, `rgba(52, 211, 153, ${0.04 + breath * 0.03})`);
    secGlow.addColorStop(1, 'rgba(52, 211, 153, 0)');
    ctx.fillStyle = secGlow;
    ctx.beginPath();
    ctx.ellipse(SECURITY_DESK.x, SECURITY_DESK.y + 10, 58, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `rgba(110, 231, 183, ${0.22 + breath * 0.16})`;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.ellipse(SECURITY_DESK.x, SECURITY_DESK.y + 10, 44, 25, 0, 0, Math.PI * 2);
    ctx.stroke();

    ctx.fillStyle = 'rgba(16, 13, 24, 0.9)';
    ctx.strokeStyle = 'rgba(52, 211, 153, 0.36)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(SECURITY_DESK.x - 36, SECURITY_DESK.y + 46, 72, 20, 7);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#86efac';
    ctx.font = 'bold 11px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText('庄园监控台', SECURITY_DESK.x, SECURITY_DESK.y + 56.5);
    ctx.restore();

    // 3. CCTV Camera lenses with sweeping amber/crimson lens cone + smooth breathing REC indicator
    for (const cam of CCTV_CAMERAS) {
      ctx.save();
      if (state.camerasActive) {
        const sweep = Math.sin(now * 0.0018 + cam.x * 0.01) * 0.42 + Math.PI * 0.5;
        const cone = ctx.createRadialGradient(cam.x, cam.y - 34, 4, cam.x, cam.y - 34, 62);
        cone.addColorStop(0, 'rgba(244, 63, 94, 0.28)');
        cone.addColorStop(1, 'rgba(244, 63, 94, 0)');
        ctx.fillStyle = cone;
        ctx.beginPath();
        ctx.moveTo(cam.x, cam.y - 34);
        ctx.arc(cam.x, cam.y - 34, 62, sweep - 0.36, sweep + 0.36);
        ctx.closePath();
        ctx.fill();
      }
      ctx.fillStyle = '#191624';
      ctx.strokeStyle = 'rgba(232, 201, 140, 0.5)';
      ctx.lineWidth = 1.6;
      ctx.beginPath();
      ctx.arc(cam.x, cam.y - 34, 10, 0, Math.PI * 2);
      ctx.fill();
      ctx.stroke();
      const ledAlpha = state.camerasActive ? 0.55 + 0.45 * Math.sin(now * 0.009) : 0.25;
      ctx.fillStyle = state.camerasActive ? `rgba(244, 63, 94, ${ledAlpha})` : '#334155';
      ctx.beginPath();
      ctx.arc(cam.x + 4.5, cam.y - 37.5, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // 4. Fire Crisis Valves: warm flickering fire-light pool + rising embers + smooth heat wave
    if (state.fireCrisis?.valves?.length) {
      for (const v of state.fireCrisis.valves) {
        ctx.save();
        if (v.fixed) {
          const okGlow = ctx.createRadialGradient(v.x, v.y + 4, 4, v.x, v.y + 4, 38);
          okGlow.addColorStop(0, 'rgba(52, 211, 153, 0.24)');
          okGlow.addColorStop(1, 'rgba(52, 211, 153, 0)');
          ctx.fillStyle = okGlow;
          ctx.beginPath();
          ctx.ellipse(v.x, v.y + 4, 38, 22, 0, 0, Math.PI * 2);
          ctx.fill();
        } else {
          const flicker = 0.78 + 0.22 * Math.sin(now * 0.014 + v.x);
          const fireGlow = ctx.createRadialGradient(v.x, v.y + 4, 6, v.x, v.y + 4, 62 * flicker);
          fireGlow.addColorStop(0, 'rgba(254, 215, 170, 0.34)');
          fireGlow.addColorStop(0.45, 'rgba(249, 115, 22, 0.26)');
          fireGlow.addColorStop(1, 'rgba(220, 38, 38, 0)');
          ctx.fillStyle = fireGlow;
          ctx.beginPath();
          ctx.ellipse(v.x, v.y + 6, 62, 36, 0, 0, Math.PI * 2);
          ctx.fill();

          const wave = (now * 0.0011 + v.x * 0.002) % 1;
          ctx.strokeStyle = `rgba(251, 146, 60, ${(1 - wave) * 0.62})`;
          ctx.lineWidth = 2 * (1 - wave * 0.5);
          ctx.beginPath();
          ctx.ellipse(v.x, v.y + 6, 22 + wave * 34, 13 + wave * 20, 0, 0, Math.PI * 2);
          ctx.stroke();

          // Rising glowing embers
          for (let i = 0; i < 4; i++) {
            const et = (now * 0.00095 + i * 0.25 + v.y * 0.001) % 1;
            const ex = v.x + Math.sin(et * 7 + i * 2.1) * 18;
            const ey = v.y + 10 - et * 48;
            ctx.fillStyle = i % 2 === 0
              ? `rgba(254, 240, 138, ${Math.sin(et * Math.PI) * 0.85})`
              : `rgba(251, 146, 60, ${Math.sin(et * Math.PI) * 0.8})`;
            ctx.beginPath();
            ctx.arc(ex, ey, 2.2 * (1 - et * 0.45), 0, Math.PI * 2);
            ctx.fill();
          }

          if (v.progressPct > 0) {
            ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
            ctx.lineWidth = 3;
            ctx.beginPath();
            ctx.arc(v.x, v.y, 34, 0, Math.PI * 2);
            ctx.stroke();
            ctx.strokeStyle = '#fde047';
            ctx.lineWidth = 3.2;
            ctx.lineCap = 'round';
            ctx.beginPath();
            ctx.arc(v.x, v.y, 34, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * v.progressPct);
            ctx.stroke();
          }
        }
        const tag = v.fixed ? `✓ ${v.label}已关` : `🔥 ${v.label}`;
        ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        const tw = ctx.measureText(tag).width + 18;
        ctx.fillStyle = v.fixed ? 'rgba(6, 40, 28, 0.9)' : 'rgba(69, 10, 10, 0.92)';
        ctx.strokeStyle = v.fixed ? 'rgba(52, 211, 153, 0.65)' : 'rgba(251, 146, 60, 0.8)';
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.roundRect(v.x - tw / 2, v.y + 48, tw, 23, 8);
        ctx.fill();
        ctx.stroke();
        ctx.fillStyle = v.fixed ? '#a7f3d0' : '#ffedd5';
        ctx.fillText(tag, v.x, v.y + 60);
        ctx.restore();
      }
    }

    // 5. Lights-out power panel: pulsing crimson emergency light pool + subtle electrical spark jitter
    if (state.lightsOut) {
      const wave = (now * 0.0012) % 1;
      ctx.save();
      const pg = ctx.createRadialGradient(POWER_BOX.x, POWER_BOX.y + 4, 6, POWER_BOX.x, POWER_BOX.y + 4, 62);
      pg.addColorStop(0, `rgba(244, 63, 94, ${0.26 + breath * 0.16})`);
      pg.addColorStop(1, 'rgba(244, 63, 94, 0)');
      ctx.fillStyle = pg;
      ctx.beginPath();
      ctx.ellipse(POWER_BOX.x, POWER_BOX.y + 6, 62, 38, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = `rgba(251, 113, 133, ${(1 - wave) * 0.65})`;
      ctx.lineWidth = 2 * (1 - wave * 0.5);
      ctx.beginPath();
      ctx.ellipse(POWER_BOX.x, POWER_BOX.y + 6, 24 + wave * 34, 15 + wave * 20, 0, 0, Math.PI * 2);
      ctx.stroke();
      // Occasional subtle electric arc flickers near panel
      if (Math.sin(now * 0.031) > 0.72) {
        ctx.strokeStyle = 'rgba(186, 230, 253, 0.85)';
        ctx.lineWidth = 1.5;
        ctx.beginPath();
        ctx.moveTo(POWER_BOX.x - 14, POWER_BOX.y - 6);
        ctx.lineTo(POWER_BOX.x - 4, POWER_BOX.y - 12);
        ctx.lineTo(POWER_BOX.x + 5, POWER_BOX.y - 4);
        ctx.lineTo(POWER_BOX.x + 15, POWER_BOX.y - 11);
        ctx.stroke();
      }
      ctx.restore();
    }

    // 6. Vents (only visible to vent-capable Ducks or godView): subtle crimson under-grate glow
    if (state.me?.canVent || godView) {
      for (const v of VENTS) {
        ctx.save();
        const vg = ctx.createRadialGradient(v.x, v.y, 4, v.x, v.y, 34);
        vg.addColorStop(0, `rgba(244, 63, 94, ${0.18 + breath * 0.1})`);
        vg.addColorStop(1, 'rgba(244, 63, 94, 0)');
        ctx.fillStyle = vg;
        ctx.beginPath();
        ctx.ellipse(v.x, v.y, 34, 22, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(251, 113, 133, ${0.28 + breath * 0.2})`;
        ctx.lineWidth = 1.3;
        ctx.beginPath();
        ctx.ellipse(v.x, v.y, 26, 17, 0, 0, Math.PI * 2);
        ctx.stroke();
        ctx.restore();
      }
    }
  }

  drawTaskLabel(ctx, t) {
    const name = t.label.length > 12 ? `${t.label.slice(0, 12)}…` : t.label;
    ctx.font = 'bold 11.5px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pw = ctx.measureText(name).width + 20;
    ctx.fillStyle = 'rgba(16, 13, 24, 0.9)';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.42)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(t.x - pw / 2, t.y + 38, pw, 22, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f6ead0';
    ctx.fillText(name, t.x, t.y + 49.5);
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

  drawDynamicShadowOverlay(vx, vy, radius, zoom, lightsOut, closedDoors = [], isBirdwatcher = false) {
    const sctx = this.shadowCtx;
    const w = this.viewW;
    const h = this.viewH;
    const scale = this.dpr * (this.shadowScale || 0.5);
    sctx.setTransform(scale, 0, 0, scale, 0, 0);
    sctx.clearRect(0, 0, w, h);

    sctx.fillStyle = lightsOut ? 'rgba(4, 6, 15, 0.94)' : 'rgba(9, 7, 15, 0.82)';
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

    const grad = sctx.createRadialGradient(sx, sy, sr * 0.22, sx, sy, sr);
    grad.addColorStop(0, 'rgba(0,0,0,1)');
    grad.addColorStop(0.72, 'rgba(0,0,0,0.92)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    sctx.fillStyle = grad;
    sctx.fill();

    // Birdwatcher X-ray aura: softly lifts fog across 1 wall/locked door within xray radius
    if (isBirdwatcher) {
      const xr = (lightsOut ? BIRDWATCHER_LIGHTS_XRAY_RADIUS : BIRDWATCHER_XRAY_RADIUS) * zoom;
      const xg = sctx.createRadialGradient(sx, sy, xr * 0.18, sx, sy, xr);
      xg.addColorStop(0, 'rgba(0,0,0,0.68)');
      xg.addColorStop(0.82, 'rgba(0,0,0,0.44)');
      xg.addColorStop(1, 'rgba(0,0,0,0)');
      sctx.fillStyle = xg;
      sctx.beginPath();
      sctx.arc(sx, sy, xr, 0, Math.PI * 2);
      sctx.fill();
    }
    sctx.restore();

    this.ctx.drawImage(this.shadowCanvas, 0, 0, w, h);

    if (isBirdwatcher) {
      const xr = (lightsOut ? BIRDWATCHER_LIGHTS_XRAY_RADIUS : BIRDWATCHER_XRAY_RADIUS) * zoom;
      const nowMs = performance.now();
      const rimBreath = 0.16 + 0.08 * Math.sin(nowMs * 0.0025);
      this.ctx.save();
      const rim = this.ctx.createRadialGradient(sx, sy, Math.max(4, xr - 24), sx, sy, xr + 6);
      rim.addColorStop(0, 'rgba(56, 189, 248, 0)');
      rim.addColorStop(0.75, `rgba(56, 189, 248, ${rimBreath})`);
      rim.addColorStop(1, 'rgba(56, 189, 248, 0)');
      this.ctx.fillStyle = rim;
      this.ctx.beginPath();
      this.ctx.arc(sx, sy, xr + 6, 0, Math.PI * 2);
      this.ctx.fill();
      this.ctx.strokeStyle = `rgba(125, 211, 252, ${rimBreath + 0.12})`;
      this.ctx.lineWidth = 1.1;
      this.ctx.beginPath();
      this.ctx.arc(sx, sy, xr, 0, Math.PI * 2);
      this.ctx.stroke();
      this.ctx.restore();
    }

    // Subtle candlelit evening warmth inside normal vision, or cool emergency lantern rim during lights-out
    this.ctx.save();
    this.ctx.globalCompositeOperation = 'lighter';
    const aura = this.ctx.createRadialGradient(sx, sy, sr * 0.08, sx, sy, sr * 0.78);
    if (lightsOut) {
      aura.addColorStop(0, 'rgba(147, 197, 253, 0.09)');
      aura.addColorStop(1, 'rgba(147, 197, 253, 0)');
    } else {
      aura.addColorStop(0, 'rgba(245, 198, 120, 0.075)');
      aura.addColorStop(0.6, 'rgba(217, 146, 72, 0.025)');
      aura.addColorStop(1, 'rgba(217, 146, 72, 0)');
    }
    this.ctx.fillStyle = aura;
    this.ctx.beginPath();
    this.ctx.arc(sx, sy, sr * 0.78, 0, Math.PI * 2);
    this.ctx.fill();
    this.ctx.restore();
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
    if (body.hiddenFromGood) {
      ctx.globalAlpha = 0.56;
    }

    const pulse = 0.5 + 0.5 * Math.sin(now * 0.0045);
    const pool = ctx.createRadialGradient(0, 10, 6, 0, 10, 60);
    if (body.hiddenFromGood) {
      pool.addColorStop(0, `rgba(190, 18, 60, ${0.22 + pulse * 0.1})`);
      pool.addColorStop(0.65, 'rgba(136, 19, 55, 0.08)');
      pool.addColorStop(1, 'rgba(136, 19, 55, 0)');
    } else {
      pool.addColorStop(0, `rgba(225, 29, 72, ${0.24 + pulse * 0.12})`);
      pool.addColorStop(0.62, 'rgba(185, 28, 46, 0.09)');
      pool.addColorStop(1, 'rgba(185, 28, 46, 0)');
    }
    ctx.fillStyle = pool;
    ctx.beginPath();
    ctx.ellipse(0, 10, 60, 28, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.strokeStyle = body.hiddenFromGood
      ? `rgba(244, 114, 182, ${0.24 + pulse * 0.18})`
      : `rgba(251, 113, 133, ${0.26 + pulse * 0.2})`;
    ctx.lineWidth = 1.3;
    ctx.beginPath();
    ctx.ellipse(0, 10, 50, 22, 0, 0, Math.PI * 2);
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
    this.drawGhostWisp(ctx, -14, -22, now);

    ctx.translate(0, -44);
    ctx.scale(this.labelScale, this.labelScale);
    const label = `倒地 · ${body.victimName || '倒地选手'}`;
    ctx.font = 'bold 11.5px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    const pw = ctx.measureText(label).width + 18;
    ctx.fillStyle = 'rgba(28, 10, 18, 0.9)';
    ctx.strokeStyle = 'rgba(244, 63, 94, 0.58)';
    ctx.lineWidth = 1.1;
    ctx.beginPath();
    ctx.roundRect(-pw / 2, -10, pw, 20, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fecdd3';
    ctx.fillText(label, 0, 0.5);
    ctx.restore();
  }

  drawGhostWisp(ctx, x, y, now) {
    // Elegant ethereal soul-wisp embers instead of a cartoonish dot-eyed ghost
    ctx.save();
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 3; i++) {
      const t = (now * 0.00048 + i * 0.33) % 1;
      const wx = x + Math.sin(t * 5.2 + i * 2.4) * (7 + i * 2);
      const wy = y + 8 - t * 28;
      const a = Math.sin(t * Math.PI) * (i === 0 ? 0.65 : 0.45);
      const r = (i === 0 ? 7.5 : 4.5) * (1 - t * 0.35);
      const g = ctx.createRadialGradient(wx, wy, 0, wx, wy, r);
      g.addColorStop(0, `rgba(224, 242, 254, ${a})`);
      g.addColorStop(0.45, `rgba(125, 211, 252, ${a * 0.55})`);
      g.addColorStop(1, 'rgba(125, 211, 252, 0)');
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(wx, wy, r, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  drawGooseCharacter(ctx, p, x, y, now, godView) {
    ctx.save();
    ctx.translate(x, y);
    if (!p.alive) ctx.globalAlpha = 0.45;

    const dt = this._frameDt || 0.016;
    const snapFresh = !this.lastSnapAt || now - this.lastSnapAt <= 400;
    const targetDir = p.facing >= 0 ? 1 : -1;
    let anim = this.animState.get(p.id);
    if (!anim) {
      anim = {
        phase: (x * 0.03) % (Math.PI * 2),
        walkBlend: 0,
        prevStepIdx: 0,
        prevX: x,
        prevY: y,
        smoothSpeed: 0,
        facingScale: targetDir
      };
      this.animState.set(p.id, anim);
    }

    // Drive walk cadence from real smoothed screen displacement so footsteps never skate out of sync
    const dxFrame = x - anim.prevX;
    const dyFrame = y - anim.prevY;
    const frameDist = Math.hypot(dxFrame, dyFrame);
    const instantSpeed = frameDist > 90 ? 0 : frameDist / dt;
    anim.prevX = x;
    anim.prevY = y;
    anim.smoothSpeed += (instantSpeed - anim.smoothSpeed) * Math.min(1, dt * 14);

    const moving = snapFresh && !p.doingTask && (anim.smoothSpeed > 18 || (p.speed > 26 && anim.smoothSpeed > 8));
    const urgent = p.bombLeftSec > 0 && p.alive;
    const targetBlend = moving ? 1 : 0;
    anim.walkBlend += (targetBlend - anim.walkBlend) * Math.min(1, dt * 12);

    // Smooth 2.5D horizontal turn (~80ms) with a generous thickness floor so sprites never squish into slivers
    anim.facingScale += (targetDir - anim.facingScale) * Math.min(1, dt * 24);
    if (Math.abs(targetDir - anim.facingScale) < 0.02) anim.facingScale = targetDir;
    const renderFacing =
      Math.abs(anim.facingScale) < 0.42 ? (anim.facingScale >= 0 ? 0.42 : -0.42) : anim.facingScale;
    const turnLift = (1 - Math.abs(anim.facingScale)) * 1.8;

    if (anim.walkBlend > 0.02) {
      const effectiveSpeed = Math.max(anim.smoothSpeed, p.speed || 150);
      const speedRatio = Math.max(0.65, Math.min(1.42, effectiveSpeed / 195));
      anim.phase += speedRatio * dt * (urgent ? 12.6 : 10.2);
    }

    const w = anim.walkBlend;
    const stepIdx = Math.floor(anim.phase / Math.PI);
    const hopSin = Math.sin(anim.phase % Math.PI);
    // Crisp Don't-Starve / chibi hop curve: quick push-off, airy apex, snappy squash on landing
    const hop = Math.pow(Math.max(0, hopSin), 0.78);

    // Emit soft dust puff right as each hop lands
    if (w > 0.42 && p.alive && stepIdx !== anim.prevStepIdx) {
      this.dustPuffs.push({
        x: x - targetDir * 7 + (Math.random() - 0.5) * 4,
        y: y + 23,
        vx: -targetDir * (8 + Math.random() * 6),
        vy: -(3.5 + Math.random() * 3.5),
        r0: urgent ? 2.8 : 2.1,
        born: now,
        life: urgent ? 340 : 280
      });
      if (this.dustPuffs.length > 48) this.dustPuffs.shift();
    }
    anim.prevStepIdx = stepIdx;

    // Grounded contact shadow dynamically shrinks & softens with hop height (replaces fake black foot dots!)
    const shadowScale = 1 - hop * 0.18 * w;
    const ringRx = 26 * shadowScale;
    ctx.fillStyle = `rgba(0, 0, 0, ${0.42 - hop * 0.12 * w})`;
    ctx.beginPath();
    ctx.ellipse(0, 26, ringRx, 8 * shadowScale, 0, 0, Math.PI * 2);
    ctx.fill();
    const baseAlpha = ctx.globalAlpha;
    ctx.fillStyle = p.color || '#e5e7eb';
    ctx.strokeStyle = p.color || '#e5e7eb';
    ctx.lineWidth = 1.6;
    ctx.beginPath();
    ctx.ellipse(0, 26, ringRx + 3.5, 9.8 * shadowScale, 0, 0, Math.PI * 2);
    ctx.globalAlpha = baseAlpha * 0.13;
    ctx.fill();
    ctx.globalAlpha = baseAlpha * 0.58;
    ctx.stroke();
    ctx.globalAlpha = baseAlpha;

    // Subtle expanding voice ripples at feet when talking
    if (p.talking) {
      ctx.save();
      for (let i = 0; i < 2; i++) {
        const vt = (now * 0.0011 + i * 0.5) % 1;
        ctx.strokeStyle = `rgba(110, 231, 183, ${(1 - vt) * 0.55})`;
        ctx.lineWidth = 1.6 * (1 - vt * 0.4);
        ctx.beginPath();
        ctx.ellipse(0, 26, 28 + vt * 22, 10 + vt * 8, 0, 0, Math.PI * 2);
        ctx.stroke();
      }
      ctx.restore();
    }

    // Lively springy hop + directional forward lean + subtle idle breathing (zero awkward pendulum sway!)
    const idleBreath = Math.sin(now * 0.003 + anim.phase * 0.2) * 0.014 * (1 - w);
    const chatNod = p.bubbleText ? Math.sin(now * 0.013) * 0.018 : 0;
    const taskBreath = p.doingTask ? Math.sin(now * 0.0045) * 0.012 : 0;
    const forwardLean = targetDir * (urgent ? 0.088 : 0.052) * w;
    const microBobTilt = Math.cos(anim.phase) * 0.016 * w;
    const tilt = forwardLean + microBobTilt + chatNod + taskBreath;
    const stepLift = hop * (urgent ? 6.4 : 4.8) * w + turnLift;
    const squashY = 1 + (hop - 0.38) * (urgent ? 0.085 : 0.062) * w + idleBreath;
    const stretchX = 1 / Math.sqrt(Math.max(0.82, squashY));

    ctx.save();
    ctx.translate(0, 24 - stepLift);
    ctx.rotate(tilt);
    ctx.scale(renderFacing * stretchX, squashY);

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

    // Refined candle-gold task aura: soft grounded light pool + gently rising warm motes (no cheap spinning dashed ring!)
    if (p.doingTask && p.alive) {
      const taskBreath = 0.5 + 0.5 * Math.sin(now * 0.0045);
      ctx.save();
      const pool = ctx.createRadialGradient(0, 24, 4, 0, 24, 44);
      pool.addColorStop(0, `rgba(246, 218, 152, ${0.22 + taskBreath * 0.1})`);
      pool.addColorStop(0.65, `rgba(232, 201, 140, ${0.07 + taskBreath * 0.04})`);
      pool.addColorStop(1, 'rgba(232, 201, 140, 0)');
      ctx.fillStyle = pool;
      ctx.beginPath();
      ctx.ellipse(0, 24, 44, 18, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 4; i++) {
        const mt = (now * 0.00055 + i * 0.25) % 1;
        const angleSeed = i * 1.9 + 0.4;
        const mx = Math.sin(angleSeed + mt * 2.8) * (16 + (i % 2) * 10);
        const my = 20 - mt * 66;
        const ma = Math.sin(mt * Math.PI) * 0.78;
        const mr = (2.2 + (i % 2) * 0.9) * (1 - mt * 0.35);
        const mg = ctx.createRadialGradient(mx, my, 0, mx, my, mr * 2.2);
        mg.addColorStop(0, `rgba(255, 250, 224, ${ma})`);
        mg.addColorStop(0.5, `rgba(246, 208, 128, ${ma * 0.55})`);
        mg.addColorStop(1, 'rgba(246, 208, 128, 0)');
        ctx.fillStyle = mg;
        ctx.beginPath();
        ctx.arc(mx, my, mr * 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    if (p.bombLeftSec > 0 && p.alive) this.drawBombAura(ctx, p.bombLeftSec, now);

    // Morphling disguise veil: ethereal violet shadow pool + rising mirage wisps (no rigid dashed circle)
    if (p.morphedAs && p.alive) {
      const mBreath = 0.5 + 0.5 * Math.sin(now * 0.005);
      ctx.save();
      const vp = ctx.createRadialGradient(0, 24, 5, 0, 24, 46);
      vp.addColorStop(0, `rgba(168, 85, 247, ${0.26 + mBreath * 0.1})`);
      vp.addColorStop(0.65, 'rgba(139, 92, 246, 0.08)');
      vp.addColorStop(1, 'rgba(139, 92, 246, 0)');
      ctx.fillStyle = vp;
      ctx.beginPath();
      ctx.ellipse(0, 24, 46, 19, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.strokeStyle = `rgba(216, 180, 254, ${0.28 + mBreath * 0.22})`;
      ctx.lineWidth = 1.3;
      ctx.beginPath();
      ctx.ellipse(0, 24, 34 + mBreath * 3, 13 + mBreath * 1.4, 0, 0, Math.PI * 2);
      ctx.stroke();

      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 3; i++) {
        const mt = (now * 0.00062 + i * 0.33) % 1;
        const mx = Math.cos(mt * 4.5 + i * 2.1) * 20;
        const my = 18 - mt * 60;
        const ma = Math.sin(mt * Math.PI) * 0.65;
        const wg = ctx.createRadialGradient(mx, my, 0, mx, my, 7);
        wg.addColorStop(0, `rgba(233, 213, 255, ${ma})`);
        wg.addColorStop(1, 'rgba(168, 85, 247, 0)');
        ctx.fillStyle = wg;
        ctx.beginPath();
        ctx.arc(mx, my, 7, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
    }

    // Labels anchored just above the sprite's head, counter-scaled for zoomed-out ghost view (bubbles drawn post-fog!)
    ctx.save();
    ctx.translate(0, -82);
    ctx.scale(this.labelScale, this.labelScale);
    let top = this.drawNameplate(ctx, p, godView);
    if (p.doingTask && p.alive) top = this.drawTaskProgressPill(ctx, top, now);
    if (p.bombLeftSec > 0 && p.alive) top = this.drawBombPill(ctx, p.bombLeftSec, top);
    void top;
    ctx.restore();
    ctx.restore();
  }

  drawBombAura(ctx, leftSec, now) {
    // Grounded pulsing heat-wave ripples + sparking fuse embers (clear danger signal without covering the sprite)
    const urgent = leftSec <= 5;
    const speed = urgent ? 0.0024 : 0.0012;
    const glowBreath = 0.5 + 0.5 * Math.sin(now * (urgent ? 0.022 : 0.01));
    ctx.save();
    const heat = ctx.createRadialGradient(0, 22, 6, 0, 22, urgent ? 58 : 46);
    heat.addColorStop(0, `rgba(239, 68, 68, ${urgent ? 0.32 + glowBreath * 0.16 : 0.18 + glowBreath * 0.08})`);
    heat.addColorStop(0.62, `rgba(249, 115, 22, ${urgent ? 0.14 : 0.06})`);
    heat.addColorStop(1, 'rgba(239, 68, 68, 0)');
    ctx.fillStyle = heat;
    ctx.beginPath();
    ctx.ellipse(0, 22, urgent ? 58 : 46, urgent ? 25 : 20, 0, 0, Math.PI * 2);
    ctx.fill();

    const rings = urgent ? 2 : 1;
    for (let i = 0; i < rings; i++) {
      const wt = (now * speed + i * 0.5) % 1;
      const ease = 1 - Math.pow(1 - wt, 2);
      ctx.strokeStyle = urgent
        ? `rgba(252, 165, 165, ${(1 - wt) * 0.82})`
        : `rgba(248, 113, 113, ${(1 - wt) * 0.62})`;
      ctx.lineWidth = (urgent ? 2.6 : 1.8) * (1 - wt * 0.45);
      ctx.beginPath();
      ctx.ellipse(0, 22, 22 + ease * (urgent ? 40 : 28), 10 + ease * (urgent ? 18 : 13), 0, 0, Math.PI * 2);
      ctx.stroke();
    }

    // Fuse sparks popping near character hip
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < (urgent ? 4 : 2); i++) {
      const st = (now * (urgent ? 0.003 : 0.0018) + i * 0.27) % 1;
      const sx = 14 + Math.cos(i * 2.3 + st * 4) * (10 + st * 14);
      const sy = -2 - st * 22 + st * st * 14;
      ctx.fillStyle = i % 2 === 0
        ? `rgba(254, 240, 138, ${(1 - st) * 0.95})`
        : `rgba(249, 115, 22, ${(1 - st) * 0.85})`;
      ctx.beginPath();
      ctx.arc(sx, sy, (urgent ? 2.4 : 1.8) * (1 - st * 0.5), 0, Math.PI * 2);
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
    const morphTag = p.morphedAs ? ` 伪→${p.morphedAs}(${p.morphedLeftSec}s)` : '';
    const bellyTag = p.swallowedCount > 0 ? ` 腹×${p.swallowedCount}` : '';
    const label = `${p.talking ? '声·' : ''}${p.name}${roleSuffix}${morphTag}${bellyTag}`;
    const pw = ctx.measureText(label).width + 30;
    ctx.fillStyle = 'rgba(16, 13, 24, 0.88)';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.28)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-pw / 2, -22, pw, 21, 8);
    ctx.fill();
    ctx.stroke();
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

  drawTaskProgressPill(ctx, top, now = performance.now()) {
    const y = top - 25;
    const w = 78;
    const h = 21;
    ctx.save();
    ctx.fillStyle = 'rgba(18, 14, 26, 0.92)';
    ctx.strokeStyle = 'rgba(232, 201, 140, 0.48)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(-w / 2, y, w, h, 8);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#f6ead0';
    ctx.font = 'bold 10px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('任务中', 0, y + 11.5);
    // Sleek animated warm-gold shimmer progress track along pill bottom
    const barW = w - 16;
    const barX = -barW / 2;
    const barY = y + 15.5;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.12)';
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, 2.8, 2);
    ctx.fill();
    ctx.save();
    ctx.beginPath();
    ctx.roundRect(barX, barY, barW, 2.8, 2);
    ctx.clip();
    const sweep = ((now * 0.00095) % 1) * (barW + 28) - 28;
    const grad = ctx.createLinearGradient(barX + sweep, 0, barX + sweep + 28, 0);
    grad.addColorStop(0, 'rgba(232, 201, 140, 0.15)');
    grad.addColorStop(0.5, '#fde68a');
    grad.addColorStop(1, 'rgba(232, 201, 140, 0.15)');
    ctx.fillStyle = grad;
    ctx.fillRect(barX, barY, barW, 2.8);
    ctx.restore();
    ctx.restore();
    return y;
  }

  drawBombPill(ctx, leftSec, top) {
    const y = top - 25;
    ctx.fillStyle = leftSec <= 5 ? 'rgba(185, 28, 46, 0.96)' : 'rgba(127, 29, 44, 0.94)';
    ctx.strokeStyle = leftSec <= 5 ? 'rgba(253, 224, 71, 0.8)' : 'rgba(251, 113, 133, 0.6)';
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.roundRect(-34, y, 68, 22, 9);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = '#fef08a';
    ctx.font = 'bold 11.5px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(`炸弹 ${leftSec}s`, 0, y + 15);
    return y;
  }

  wrapBubble(ctx, text) {
    const hit = this.bubbleCache.get(text);
    if (hit) return hit;
    const maxLinePx = 228;
    const noLineStart = /^[。！？，、；：…,.!?;:」』）】》]/;
    const lines = [];
    let cur = '';
    for (const ch of text) {
      if (cur && ctx.measureText(cur + ch).width > maxLinePx) {
        if (noLineStart.test(ch)) {
          cur += ch;
          continue;
        }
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

  drawSpeechBubble(ctx, text, top, worldX = this.camX, isSecretDuck = false) {
    ctx.font = 'bold 12px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    const displayText = isSecretDuck ? `🤫 ${text}` : text;
    const { lines, textW } = this.wrapBubble(ctx, displayText);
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
    ctx.fillStyle = isSecretDuck ? 'rgba(56, 12, 24, 0.95)' : 'rgba(19, 15, 28, 0.94)';
    ctx.strokeStyle = isSecretDuck ? 'rgba(248, 113, 113, 0.85)' : 'rgba(232, 201, 140, 0.65)';
    ctx.lineWidth = isSecretDuck ? 1.8 : 1.4;
    ctx.beginPath();
    ctx.roundRect(bx, by, bw, bh, 10);
    ctx.fill();
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(-5, by + bh);
    ctx.lineTo(5, by + bh);
    ctx.lineTo(0, by + bh + 6);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = isSecretDuck ? '#fecaca' : '#f6ead0';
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
    if (state?.viewerMode === 'guess') return;
    if (!this.miniCssW && !this.syncMinimapSize()) return;
    const ctx = this.miniCtx;
    const mw = this.miniCssW;
    const mh = this.miniCssH;
    const sx = mw / WORLD_W;
    const sy = mh / WORLD_H;

    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, mw, mh);
    // Antique-gold manor blueprint palette (calm dark velvet base so tactical markers pop cleanly)
    ctx.fillStyle = '#110d18';
    ctx.fillRect(0, 0, mw, mh);
    for (const r of ROOMS) {
      ctx.fillStyle =
        r.id === 'dining'
          ? 'rgba(110, 30, 48, 0.48)'
          : r.floor === 'garden'
            ? 'rgba(30, 56, 46, 0.44)'
            : 'rgba(48, 40, 62, 0.56)';
      for (const z of r.zones || [r]) {
        ctx.fillRect(z.x * sx, z.y * sy, z.w * sx, z.h * sy);
      }
    }

    ctx.fillStyle = '#8b755b';
    for (const w of STRUCTURAL_WALLS) {
      ctx.fillRect(w.x * sx, w.y * sy, Math.max(1.4, w.w * sx), Math.max(1.4, w.h * sy));
    }
    ctx.fillStyle = '#7dd3fc';
    for (const win of WINDOWS) {
      ctx.fillRect(win.x * sx, win.y * sy, Math.max(2, win.w * sx), Math.max(2, win.h * sy));
    }
    ctx.fillStyle = '#f43f5e';
    for (const d of closedDoors) {
      ctx.fillRect(d.x * sx, d.y * sy, Math.max(3, d.w * sx), Math.max(3, d.h * sy));
    }

    this.drawMiniDot(ctx, SECURITY_DESK.x * sx, SECURITY_DESK.y * sy, 3.2, '#34d399');
    for (const t of TASKS) {
      if (myTaskIds.has(t.id)) this.drawMiniDot(ctx, t.x * sx, t.y * sy, 3.4, '#e8c98c');
    }
    if (state.lightsOut) this.drawMiniDot(ctx, POWER_BOX.x * sx, POWER_BOX.y * sy, 4.6, '#f43f5e');
    if (state.fireCrisis?.valves?.length) {
      for (const v of state.fireCrisis.valves) {
        if (!v.fixed) this.drawMiniDot(ctx, v.x * sx, v.y * sy, 4.8, '#fb923c');
      }
    }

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
      配电室: '配电室',
      古董茶室: '茶室'
    };
    ctx.font = 'bold 8.5px "Microsoft YaHei", sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.lineJoin = 'round';
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = 'rgba(10, 8, 16, 0.92)';
    ctx.fillStyle = 'rgba(238, 224, 196, 0.88)';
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
