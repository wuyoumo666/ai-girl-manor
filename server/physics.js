import { ROUND_TABLE, WALLS, WORLD_H, WORLD_W } from '../shared/manorMap.js';
import {
  BIRDWATCHER_LIGHTS_XRAY_RADIUS,
  BIRDWATCHER_XRAY_RADIUS,
  DUCK_VISION_RADIUS,
  isDuckRole,
  LIGHTS_VISION_RADIUS,
  NORMAL_VISION_RADIUS,
  PLAYER_RADIUS,
  ROLES
} from '../shared/protocol.js';

export function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

export function dist2D(ax, ay, bx, by) {
  return Math.hypot(bx - ax, by - ay);
}

export function canPlayerSeeBody(viewer, body, lightsOut, closedDoors) {
  if (body.hiddenFromGood && ROLES[viewer.role]?.faction === 'goose') return false;
  return canPlayerSeePoint(viewer, body.x, body.y, lightsOut, closedDoors);
}

export function isWithinReach(player, target, range, closedDoors) {
  return dist2D(player.x, player.y, target.x, target.y) <= range &&
    isSegmentClear(player.x, player.y, target.x, target.y, 0, false, closedDoors);
}

export function resolveWallCollision(x, y, radius = PLAYER_RADIUS, closedDoors = []) {
  let nx = clamp(x, 44 + radius, WORLD_W - 44 - radius);
  let ny = clamp(y, 44 + radius, WORLD_H - 44 - radius);
  const blockers = closedDoors.length ? [...WALLS, ...closedDoors] : WALLS;

  for (let pass = 0; pass < 2; pass++) {
    for (const w of blockers) {
      const cx = clamp(nx, w.x, w.x + w.w);
      const cy = clamp(ny, w.y, w.y + w.h);
      const dx = nx - cx;
      const dy = ny - cy;
      const dSq = dx * dx + dy * dy;
      if (dSq < radius * radius) {
        if (dSq > 1e-6) {
          const d = Math.sqrt(dSq);
          nx += (dx / d) * (radius - d);
          ny += (dy / d) * (radius - d);
        } else {
          const left = nx - w.x;
          const right = w.x + w.w - nx;
          const top = ny - w.y;
          const bottom = w.y + w.h - ny;
          const m = Math.min(left, right, top, bottom);
          if (m === left) nx = w.x - radius;
          else if (m === right) nx = w.x + w.w + radius;
          else if (m === top) ny = w.y - radius;
          else ny = w.y + w.h + radius;
        }
      }
    }

    // Solid circular Dining Hall round table
    const tdx = nx - ROUND_TABLE.x;
    const tdy = ny - ROUND_TABLE.y;
    const tDist = Math.hypot(tdx, tdy);
    const minTableDist = ROUND_TABLE.radius + radius;
    if (tDist < minTableDist) {
      if (tDist > 1e-4) {
        nx = ROUND_TABLE.x + (tdx / tDist) * minTableDist;
        ny = ROUND_TABLE.y + (tdy / tDist) * minTableDist;
      } else {
        nx = ROUND_TABLE.x;
        ny = ROUND_TABLE.y + minTableDist;
      }
    }
  }
  return { x: nx, y: ny };
}

export function resolveBodyCollisions(players, radius = PLAYER_RADIUS, closedDoors = []) {
  const minDist = radius * 1.85;
  const minSq = minDist * minDist;
  for (let i = 0; i < players.length; i++) {
    const a = players[i];
    if (!a.alive) continue;
    for (let j = i + 1; j < players.length; j++) {
      const b = players[j];
      if (!b.alive) continue;
      let dx = b.x - a.x;
      let dy = b.y - a.y;
      const dSq = dx * dx + dy * dy;
      if (dSq >= minSq) continue;
      let d = Math.sqrt(dSq);
      if (d < 1e-4) {
        dx = 1;
        dy = 0;
        d = 1;
      }
      const push = (minDist - d) * 0.45;
      const nx = dx / d;
      const ny = dy / d;
      const ra = resolveWallCollision(a.x - nx * push, a.y - ny * push, radius, closedDoors);
      const rb = resolveWallCollision(b.x + nx * push, b.y + ny * push, radius, closedDoors);
      a.x = ra.x;
      a.y = ra.y;
      b.x = rb.x;
      b.y = rb.y;
    }
  }
}

export function segmentIntersectsRect(x1, y1, x2, y2, rect, pad = 0) {
  const minX = rect.x - pad;
  const maxX = rect.x + rect.w + pad;
  const minY = rect.y - pad;
  const maxY = rect.y + rect.h + pad;

  let tMin = 0;
  let tMax = 1;
  const dx = x2 - x1;
  const dy = y2 - y1;

  if (Math.abs(dx) < 1e-8) {
    if (x1 < minX || x1 > maxX) return false;
  } else {
    let t1 = (minX - x1) / dx;
    let t2 = (maxX - x1) / dx;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }

  if (Math.abs(dy) < 1e-8) {
    if (y1 < minY || y1 > maxY) return false;
  } else {
    let t1 = (minY - y1) / dy;
    let t2 = (maxY - y1) / dy;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return false;
  }
  return true;
}

export function isSegmentClear(
  x1,
  y1,
  x2,
  y2,
  pad = 0,
  checkTable = false,
  closedDoors = [],
  ignoreTransparent = false
) {
  for (const w of WALLS) {
    if (ignoreTransparent && w.transparent) continue;
    if (segmentIntersectsRect(x1, y1, x2, y2, w, pad)) return false;
  }
  for (const d of closedDoors) {
    if (segmentIntersectsRect(x1, y1, x2, y2, d, pad)) return false;
  }
  if (checkTable) {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const lenSq = dx * dx + dy * dy || 1;
    const t = clamp(((ROUND_TABLE.x - x1) * dx + (ROUND_TABLE.y - y1) * dy) / lenSq, 0, 1);
    const cx = x1 + t * dx;
    const cy = y1 + t * dy;
    if (Math.hypot(cx - ROUND_TABLE.x, cy - ROUND_TABLE.y) < ROUND_TABLE.radius + pad) {
      return false;
    }
  }
  return true;
}

export function countBlockedWalls(x1, y1, x2, y2, closedDoors = [], limit = 2) {
  let count = 0;
  for (const w of WALLS) {
    if (w.transparent) continue;
    if (segmentIntersectsRect(x1, y1, x2, y2, w, 0)) {
      count++;
      if (count >= limit) return count;
    }
  }
  for (const d of closedDoors) {
    if (segmentIntersectsRect(x1, y1, x2, y2, d, 0)) {
      count++;
      if (count >= limit) return count;
    }
  }
  return count;
}

export function getVisionRadius(player, lightsOut) {
  if (!player.alive) return 900; // Ghosts see the whole manor
  if (isDuckRole(player.role)) return lightsOut ? 480 : DUCK_VISION_RADIUS;
  return lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;
}

export function canPlayerSeePoint(viewer, tx, ty, lightsOut, closedDoors = []) {
  const d = dist2D(viewer.x, viewer.y, tx, ty);
  const maxR = getVisionRadius(viewer, lightsOut);
  if (d <= maxR && isSegmentClear(viewer.x, viewer.y, tx, ty, 0, false, closedDoors, true)) {
    return true;
  }
  // Birdwatcher can peer through a single interior wall or locked door within limited range.
  if (viewer?.alive && viewer.role === 'birdwatcher') {
    const xrayR = lightsOut ? BIRDWATCHER_LIGHTS_XRAY_RADIUS : BIRDWATCHER_XRAY_RADIUS;
    if (d <= xrayR && countBlockedWalls(viewer.x, viewer.y, tx, ty, closedDoors, 2) <= 1) {
      return true;
    }
  }
  return false;
}
