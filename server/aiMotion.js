import {
  BELL_POINT,
  getRoomAt,
  POWER_BOX,
  ROOM_ANCHORS,
  ROOMS,
  TASKS,
  VENTS,
  WAYPOINTS
} from '../shared/manorMap.js';
import {
  isDuckRole,
  KILL_RANGE,
  OPENING_KILL_LOCK_SEC,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  REPORT_RANGE,
  ROLES,
  TASK_RANGE,
  VENT_RANGE
} from '../shared/protocol.js';
import { getKillWitnesses, isSafeDuckKill, isSafeDuckVent } from './aiMemory.js';
import { stepAIRoamChat } from './aiRoamChat.js';
import {
  detectTacticalTrigger,
  triggerFastTacticalDecision
} from './aiTactical.js';
import { canPlayerSeePoint, dist2D, isSegmentClear } from './physics.js';

const WP_MAP = new Map(WAYPOINTS.map((w) => [w.id, w]));

function nearestWaypoint(x, y) {
  let best = WAYPOINTS[0];
  let bestScore = Infinity;
  for (const wp of WAYPOINTS) {
    const d = dist2D(x, y, wp.x, wp.y);
    const clear = isSegmentClear(x, y, wp.x, wp.y, PLAYER_RADIUS * 0.6, true);
    const score = clear ? d : d + 450;
    if (score < bestScore) {
      bestScore = score;
      best = wp;
    }
  }
  return best;
}

export function findPath2D(fx, fy, tx, ty) {
  if (isSegmentClear(fx, fy, tx, ty, PLAYER_RADIUS * 0.7, true)) {
    return [{ x: tx, y: ty }];
  }
  const start = nearestWaypoint(fx, fy);
  const goal = nearestWaypoint(tx, ty);
  if (start.id === goal.id) return [{ x: goal.x, y: goal.y }, { x: tx, y: ty }];

  const dist = new Map([[start.id, 0]]);
  const prev = new Map();
  const unvisited = new Set(WAYPOINTS.map((w) => w.id));

  while (unvisited.size > 0) {
    let cur = null;
    let best = Infinity;
    for (const id of unvisited) {
      const d = dist.get(id) ?? Infinity;
      if (d < best) {
        best = d;
        cur = id;
      }
    }
    if (!cur || best === Infinity || cur === goal.id) break;
    unvisited.delete(cur);

    const node = WP_MAP.get(cur);
    for (const nbId of node.neighbors) {
      if (!unvisited.has(nbId)) continue;
      const nb = WP_MAP.get(nbId);
      const alt = best + dist2D(node.x, node.y, nb.x, nb.y);
      if (alt < (dist.get(nbId) ?? Infinity)) {
        dist.set(nbId, alt);
        prev.set(nbId, cur);
      }
    }
  }

  const chain = [];
  let c = goal.id;
  while (c) {
    const wp = WP_MAP.get(c);
    chain.push({ x: wp.x, y: wp.y });
    c = prev.get(c);
  }
  chain.reverse();
  chain.push({ x: tx, y: ty });
  while (
    chain.length > 1 &&
    isSegmentClear(fx, fy, chain[1].x, chain[1].y, PLAYER_RADIUS * 0.7, true)
  ) {
    chain.shift();
  }
  return chain;
}

function getRoomAnchor(roomName) {
  if (ROOM_ANCHORS[roomName]) return ROOM_ANCHORS[roomName];
  const rm = ROOMS.find((r) => r.name === roomName) || ROOMS[1];
  return ROOM_ANCHORS[rm.name] || { x: rm.x + rm.w * 0.5, y: rm.y + rm.h * 0.5 };
}

function moveAlongPath(player, tx, ty, engine, dt, now, speedMult = 1) {
  const ai = player.ai;
  const moved = !ai.goal || dist2D(ai.goal.x, ai.goal.y, tx, ty) > 48;
  let stuck = false;
  if (now - ai.lastStuckAt > 1400) {
    if (ai.lastPos && dist2D(player.x, player.y, ai.lastPos.x, ai.lastPos.y) < 10) stuck = true;
    ai.lastPos = { x: player.x, y: player.y };
    ai.lastStuckAt = now;
  }

  if (!ai.path.length || moved || stuck) {
    ai.goal = { x: tx, y: ty };
    ai.path = findPath2D(player.x, player.y, tx, ty);
  }
  while (ai.path.length > 1 && dist2D(player.x, player.y, ai.path[0].x, ai.path[0].y) < 28) {
    ai.path.shift();
  }
  const next = ai.path[0] || { x: tx, y: ty };
  const dx = next.x - player.x;
  const dy = next.y - player.y;
  const d = Math.hypot(dx, dy);
  if (d < 14) return false;
  engine.movePlayer(player, (dx / d) * PLAYER_SPEED * speedMult, (dy / d) * PLAYER_SPEED * speedMult, dt, now);
  return true;
}

export function updateWitnessLog(player, engine, now) {
  if (!player.alive || player.swallowedBy) return;
  const ai = player.ai;
  if (now - ai.lastScanAt < 950) return;
  ai.lastScanAt = now;

  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const myRoom = getRoomAt(player.x, player.y).name;
  if (ai.roomHistory[ai.roomHistory.length - 1] !== myRoom) {
    ai.roomHistory.push(myRoom);
    if (ai.roomHistory.length > 12) ai.roomHistory.shift();
  }
  if (!ai.coTravelCounts) ai.coTravelCounts = new Map();
  if (!ai.coTravelCleared) ai.coTravelCleared = new Set();

  for (const other of engine.players) {
    if (!other.alive || other.swallowedBy || other.id === player.id) continue;
    if (!canPlayerSeePoint(player, other.x, other.y, engine.lightsOut, closedDoors)) continue;

    // Morphling disguise fools normal roam sightings too!
    const disp = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(other, now) : { name: other.name };
    const seenName = disp.name;
    const rName = getRoomAt(other.x, other.y).name;
    // Track sustained co-travel so paired players genuinely remember walking together as mutual alibi!
    if (dist2D(player.x, player.y, other.x, other.y) <= 270) {
      const cnt = (ai.coTravelCounts.get(seenName) || 0) + 1;
      ai.coTravelCounts.set(seenName, cnt);
      if (cnt === 4 && !ai.coTravelCleared.has(seenName) && ROLES[player.role].faction === 'goose') {
        ai.coTravelCleared.add(seenName);
        player.addClue(`本轮与 ${seenName} 长时间同行互保（在 ${rName} 等处一直一起走）`, seenName, -14, now);
      }
    }
    // Record timestamped room sighting for automatic Round-Table lie detection!
    if (!ai.sightings) ai.sightings = [];
    const lastS = ai.sightings.at(-1);
    if (!lastS || lastS.name !== seenName || lastS.room !== rName || now - lastS.at > 4000) {
      ai.sightings.push({ name: seenName, room: rName, at: now });
      if (ai.sightings.length > 24) ai.sightings.shift();
    }
    if (other.lastVentedAt > 0 && other.lastVentedAt > now - 3500) {
      // Duck teammates NEVER treat their own partner venting as an enemy hard clue!
      if (isDuckRole(player.role) && isDuckRole(other.role)) continue;
      player.addClue(`亲眼看见 ${seenName} 在 ${rName} 钻地下密道（实锤坏鸭）`, seenName, 95, now);
      continue;
    }

    const nearBody = engine.bodies.find((b) => dist2D(other.x, other.y, b.x, b.y) < 190);
    if (nearBody) {
      if (isDuckRole(player.role) && isDuckRole(other.role)) continue;
      // Suspicious clue for Round-Table discussion, NOT hard kill proof (could be an innocent Goose walking up to report!)
      player.addClue(
        `在 ${rName} 撞见 ${seenName} 站在 ${nearBody.victimName} 倒地现场旁边！`,
        seenName,
        40,
        now
      );
      continue;
    }

    if (other.doingTaskId) {
      // Task bar updates in batches of 4, so seeing someone at a task only proves presence (cannot verify real vs fake task!)
      player.addClue(`在 ${rName} 看到 ${seenName} 正在做任务`, seenName, -4, now);
    } else {
      player.addClue(`在 ${rName} 碰见过 ${seenName}`, seenName, 0, now);
    }
  }
}

function executeTacticalOrder(player, engine, dt, now) {
  const tac = player.ai.tactical;
  if (!tac?.action || tac.action === 'continue' || now >= tac.expiresAt) return false;

  if (tac.action === 'investigate_sound' && player.ai.heardSound) {
    const hs = player.ai.heardSound;
    player.statusText = `🔊 循声前往${hs.roomName}排查`;
    if (dist2D(player.x, player.y, hs.x, hs.y) < 95 || now >= hs.expiresAt) {
      player.ai.heardSound = null;
      tac.action = null;
      return false;
    }
    moveAlongPath(player, hs.x, hs.y, engine, dt, now, 1.03);
    return true;
  }

  if (tac.action === 'goto' && tac.roomName) {
    const rm = ROOMS.find((r) => r.name === tac.roomName);
    if (!rm) {
      tac.action = null;
      return false;
    }
    const anchor = getRoomAnchor(rm.name);
    player.statusText = `🧭 前往${rm.name}`;
    if (dist2D(player.x, player.y, anchor.x, anchor.y) < 62) {
      tac.action = null;
      player.ai.pauseUntil = now + 1800 + Math.random() * 1200;
      player.statusText = `👀 在${rm.name}环顾四周`;
      return true;
    }
    moveAlongPath(player, anchor.x, anchor.y, engine, dt, now, 0.96);
    return true;
  }

  if (tac.action === 'do_task') {
    const isGoose = ROLES[player.role].faction === 'goose';
    const doneSet = isGoose ? player.completedTasks : (player.ai.fakeDoneTasks ||= new Set());
    const pending = player.tasks.filter((tId) => !doneSet.has(tId));
    const taskObj = pending.length ? TASKS.find((t) => t.id === pending[0]) : null;
    if (!taskObj) {
      tac.action = null;
      return false;
    }
    if (dist2D(player.x, player.y, taskObj.x, taskObj.y) <= TASK_RANGE - 15) {
      player.doingTaskId = taskObj.id;
      player.statusText = `${taskObj.icon} ${taskObj.roomName}·${isGoose ? '' : '伪装'}${taskObj.label}`;
      if (isGoose) {
        engine.progressPlayerTask(player, taskObj, dt * 0.28, now);
      } else {
        if (!player.ai.fakeTaskUntil) player.ai.fakeTaskUntil = now + 4200;
        if (now >= player.ai.fakeTaskUntil) {
          doneSet.add(taskObj.id);
          player.ai.fakeTaskUntil = 0;
          tac.action = null;
        }
      }
      return true;
    }
    player.statusText = `🚶 去${taskObj.roomName}做任务`;
    moveAlongPath(player, taskObj.x, taskObj.y, engine, dt, now, 0.95);
    return true;
  }

  if (tac.action === 'lights_out' && isDuckRole(player.role)) {
    engine.triggerLightsOut(player, now);
    tac.action = null;
    return false;
  }

  if (tac.action === 'door_lock' && isDuckRole(player.role)) {
    engine.triggerDoorLock(player, now);
    tac.action = null;
    return false;
  }

  if (tac.action === 'morph' && player.role === 'morphling') {
    if (engine.canMorph(player, now)) {
      engine.activateMorph(player, now);
      tac.action = null;
      return true;
    }
    const sampleTgt =
      (tac.targetId && engine.players.find((p) => p.id === tac.targetId && p.alive && !p.swallowedBy && !isDuckRole(p.role))) ||
      engine.players
        .filter((p) => p.alive && !p.swallowedBy && p.id !== player.id && !isDuckRole(p.role))
        .sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y))[0];
    if (!sampleTgt) {
      tac.action = null;
      return false;
    }
    player.statusText = `🧪 贴近采样 ${sampleTgt.name}`;
    if (dist2D(player.x, player.y, sampleTgt.x, sampleTgt.y) <= 120) {
      if (engine.sampleForMorph(player, sampleTgt, now)) engine.activateMorph(player, now);
      tac.action = null;
      return true;
    }
    moveAlongPath(player, sampleTgt.x, sampleTgt.y, engine, dt, now, 1.03);
    return true;
  }

  if (tac.action === 'vent' && isDuckRole(player.role)) {
    const vent = VENTS.reduce((best, v) =>
      dist2D(player.x, player.y, v.x, v.y) < dist2D(player.x, player.y, best.x, best.y) ? v : best
    );
    // Strict witness gate: NEVER jump into or pop out of a vent right in front of witnesses!
    if (!isSafeDuckVent(player, vent, engine, now)) {
      tac.action = null;
      player.statusText = '🎭 密道口有人，改走正门装好人';
      player.lastThought = '⚠️ 密道口附近有目击者，绝不当面钻管，镇定走正门！';
      return false;
    }
    if (dist2D(player.x, player.y, vent.x, vent.y) <= VENT_RANGE) {
      engine.useVent(player, vent, now);
      tac.action = null;
      return true;
    }
    moveAlongPath(player, vent.x, vent.y, engine, dt, now, 1.06);
    player.statusText = `🕳️ 确认无人，潜往${vent.roomName}密道`;
    return true;
  }

  if (tac.action === 'call_bell') {
    // Official rule: cannot ring emergency bell while lights are out or out of uses!
    if (engine.lightsOut) {
      tac.action = 'fix_power';
      return false;
    }
    if ((player.meetingsLeft ?? 0) <= 0) {
      tac.action = null;
      return false;
    }
    player.statusText = '🔔 冲回宴会厅拍铃！';
    if (dist2D(player.x, player.y, BELL_POINT.x, BELL_POINT.y) <= BELL_POINT.interactRadius) {
      if (engine.ringEmergencyBell(player, now)) tac.action = null;
      return true;
    }
    moveAlongPath(player, BELL_POINT.x, BELL_POINT.y, engine, dt, now, 1.05);
    return true;
  }

  if (tac.action === 'fix_power' && engine.lightsOut) {
    player.statusText = '⚡ 赶往配电室抢修电闸';
    if (dist2D(player.x, player.y, POWER_BOX.x, POWER_BOX.y) <= POWER_BOX.radius) {
      engine.progressPowerFix(player, dt, now);
      return true;
    }
    moveAlongPath(player, POWER_BOX.x, POWER_BOX.y, engine, dt, now, 1.03);
    return true;
  }

  const target = tac.targetId
    ? engine.players.find((p) => p.id === tac.targetId && p.alive && !p.swallowedBy)
    : null;
  if (!target) return false;

  if (tac.action === 'inspect' && player.role === 'detective' && engine.canInspect(player, now)) {
    player.statusText = `🔍 贴近查验 ${target.name} 是否带血`;
    if (dist2D(player.x, player.y, target.x, target.y) <= 122) {
      engine.inspectPlayer(player, target, now);
      tac.action = null;
      return true;
    }
    moveAlongPath(player, target.x, target.y, engine, dt, now, 1.04);
    return true;
  }

  if (tac.action === 'pelican_eat' && player.role === 'pelican' && engine.canPelicanEat(player, now)) {
    player.statusText = `🦅 张嘴冲向 ${target.name} 吞噬`;
    if (dist2D(player.x, player.y, target.x, target.y) <= KILL_RANGE - 6) {
      engine.pelicanSwallow(player, target, now);
      tac.action = null;
      return true;
    }
    moveAlongPath(player, target.x, target.y, engine, dt, now, 1.07);
    return true;
  }

  if ((tac.action === 'strike' || tac.action === 'ambush_kill') && engine.canPlayerKill(player, now)) {
    if (tac.action === 'ambush_kill' && isDuckRole(player.role) && engine.canDoorLock?.(now)) {
      engine.triggerDoorLock(player, now);
      tac.action = 'strike';
    }
    if (player.role === 'morphling' && engine.canMorph(player, now) && dist2D(player.x, player.y, target.x, target.y) < 250) {
      engine.activateMorph(player, now);
    }
    // Only apply automatic abort for non-LLM local fallback orders; if a real LLM explicitly chose to strike (even risky!), honor the AI's own decision!
    if (isDuckRole(player.role) && tac.source !== 'llm' && !isSafeDuckKill(player, target, engine, now)) {
      // A coach's "find a chance" order means waiting for the witnesses to leave, not dropping the order.
      if (tac.fromWhisper) {
        player.statusText = `👀 尾随 ${target.name} 等待落单`;
        if (dist2D(player.x, player.y, target.x, target.y) > 170) {
          moveAlongPath(player, target.x, target.y, engine, dt, now, 0.95);
        }
        return true;
      }
      tac.action = null;
      player.statusText = '🎭 附近有目击者，收刀装好人';
      player.lastThought = `⚠️ ${target.name} 旁边有目击者，暂不硬刀，假装路过！`;
      return false;
    }
    player.statusText = player.role === 'demolitionist' ? `💣 贴近给 ${target.name} 埋定时炸弹` : `🔪 贴近锁定 ${target.name}`;
    if (dist2D(player.x, player.y, target.x, target.y) <= KILL_RANGE - 6) {
      const ok = engine.tryKill(player, target, now);
      if (ok && isDuckRole(player.role)) player.ai.fleeAfterKillUntil = now + 6000;
      tac.action = null;
      return true;
    }
    moveAlongPath(player, target.x, target.y, engine, dt, now, 1.06);
    return true;
  }

  if (tac.action === 'follow') {
    player.statusText = tac.statusText || `🤝 与 ${target.name} 结伴同行`;
    if (dist2D(player.x, player.y, target.x, target.y) > 78) {
      moveAlongPath(player, target.x, target.y, engine, dt, now, 0.98);
    }
    return true;
  }

  if (tac.action === 'avoid') {
    player.statusText = tac.statusText || `🏃 主动远离 ${target.name}`;
    const curRoom = getRoomAt(player.x, player.y).name;
    const candidates = ROOMS.filter((r) => r.name !== curRoom);
    const farRoom = candidates.reduce((best, r) => {
      const a = getRoomAnchor(r.name);
      const ba = getRoomAnchor(best.name);
      return dist2D(a.x, a.y, target.x, target.y) > dist2D(ba.x, ba.y, target.x, target.y) ? r : best;
    }, candidates[0] || ROOMS[0]);
    const dest = getRoomAnchor(farRoom.name);
    moveAlongPath(player, dest.x, dest.y, engine, dt, now, 1.04);
    return true;
  }

  return false;
}

export function stepAIRoam(player, engine, dt, now) {
  if (!player.alive || player.swallowedBy) return;
  updateWitnessLog(player, engine, now);
  player.doingTaskId = null;
  const ai = player.ai;

  // 0. TOP PRIORITY: Carrying an armed Demolitionist timed bomb -> hot-potato sprint to pass it!
  if (player.bomb && now >= player.bomb.armedAt) {
    const secLeft = Math.max(1, Math.ceil((player.bomb.explodesAt - now) / 1000));
    const candidates = engine.players
      .filter((o) => o.alive && !o.swallowedBy && o.id !== player.id && !o.bomb)
      .sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y));
    const nonMate = isDuckRole(player.role) ? candidates.filter((o) => !isDuckRole(o.role)) : candidates;
    const freshTarget = nonMate.find(
      (o) => o.id !== player.bomb.prevHolderId && dist2D(player.x, player.y, o.x, o.y) < 460
    );
    const victim = freshTarget || nonMate[0] || candidates[0];
    if (victim) {
      player.statusText = `💣 炸弹倒计时${secLeft}s！狂奔传给 ${victim.name}`;
      if (dist2D(player.x, player.y, victim.x, victim.y) <= 94) {
        engine.tryPassBomb(player, victim, now);
        return;
      }
      moveAlongPath(player, victim.x, victim.y, engine, dt, now, 1.12);
      return;
    }
  }

  // 0.2 Bomb Escape Reflex: ONLY players who personally planted or passed a bomb know who carries it and sprint away!
  // Bystanders CANNOT see bombs on others until a bomb is actually passed onto them!
  const bombThreat =
    ai.fleeBombUntil && now < ai.fleeBombUntil
      ? engine.players.find((o) => o.id === ai.fleeBombFromId && o.alive && !o.swallowedBy && o.bomb)
      : null;
  if (bombThreat && !player.bomb) {
    const safeRoom = [...ROOMS]
      .sort((a, b) => {
        const aa = getRoomAnchor(a.name);
        const bb = getRoomAnchor(b.name);
        return dist2D(bombThreat.x, bombThreat.y, bb.x, bb.y) - dist2D(bombThreat.x, bombThreat.y, aa.x, aa.y);
      })[0];
    const escapePt = getRoomAnchor(safeRoom.name);
    player.statusText = `🏃 刚甩掉炸弹，全速远离 ${bombThreat.name}！`;
    moveAlongPath(player, escapePt.x, escapePt.y, engine, dt, now, 1.07);
    return;
  }

  // 0.5 Non-blocking fast tactical reflex + proximity banter chat
  const trigger = detectTacticalTrigger(player, engine, now);
  if (trigger) triggerFastTacticalDecision(player, engine, trigger, now);
  stepAIRoamChat(player, engine, now);

  // 1. Check visible bodies (respecting walls, lights, AND locked doors!)
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const visibleBody = engine.bodies.find((b) =>
    canPlayerSeePoint(player, b.x, b.y, engine.lightsOut, closedDoors)
  );
  if (visibleBody) {
    if (player.role === 'dodo') {
      // Dodo intentionally dances near corpse to look guilty and get voted out!
      if (dist2D(player.x, player.y, visibleBody.x, visibleBody.y) > 45) {
        moveAlongPath(player, visibleBody.x + 25, visibleBody.y, engine, dt, now, 0.85);
      }
      return;
    }
    // Good Geese report bodies; Pelican ONLY reports if holding someone in belly (instant digestion!)
    const wantsReport =
      ROLES[player.role].faction === 'goose' ||
      (player.role === 'pelican' && (player.swallowedIds?.length || 0) > 0);
    if (wantsReport) {
      if (dist2D(player.x, player.y, visibleBody.x, visibleBody.y) <= REPORT_RANGE) {
        engine.reportBody(player, visibleBody, now);
        return;
      }
      moveAlongPath(player, visibleBody.x, visibleBody.y, engine, dt, now, 1.05);
      return;
    }
  }

  // 1.5 Execute active fast tactical order if one is live
  if (executeTacticalOrder(player, engine, dt, now)) return;

  // 2. Duck Faction AI (Duck / Morphling / Demolitionist): ruthless hunting when ready; fake tasks/patrol on cooldown!
  if (isDuckRole(player.role)) {
    // Morphling passively collects DNA sample whenever brushing past a living non-Duck (and refreshes if old sample died!)
    if (player.role === 'morphling') {
      const sampleAlive =
        player.morphSample &&
        engine.players.some((p) => p.id === player.morphSample.targetId && p.alive && !p.swallowedBy);
      if (!sampleAlive) {
        player.morphSample = null;
        const sampleTarget = engine.players.find(
          (o) =>
            o.alive &&
            !o.swallowedBy &&
            o.id !== player.id &&
            !isDuckRole(o.role) &&
            dist2D(player.x, player.y, o.x, o.y) <= 138
        );
        if (sampleTarget) engine.sampleForMorph(player, sampleTarget, now);
      }
    }

    // Just killed or planted bomb? Escape via vent ONLY if vent is 100% witness-free; otherwise walk calmly out the door!
    if (now < ai.fleeAfterKillUntil) {
      const vent = VENTS.reduce((best, v) =>
        dist2D(player.x, player.y, v.x, v.y) < dist2D(player.x, player.y, best.x, best.y) ? v : best
      );
      if (isSafeDuckVent(player, vent, engine, now)) {
        player.statusText = `🕳️ 确认无目击，潜向${vent.roomName}密道脱身`;
        if (dist2D(player.x, player.y, vent.x, vent.y) <= VENT_RANGE) {
          engine.useVent(player, vent, now);
          ai.fleeAfterKillUntil = 0;
          return;
        }
        moveAlongPath(player, vent.x, vent.y, engine, dt, now, 1.06);
        return;
      }
      // Vent is watched -> walk calmly into an adjacent room pretending to be an innocent Goose!
      const curRoom = getRoomAt(player.x, player.y).name;
      const escapeRm = ROOMS.find((r) => r.name !== curRoom && r.id !== 'electrical') || ROOMS[1];
      const escapePt = getRoomAnchor(escapeRm.name);
      player.statusText = `🎭 密道有目击，镇定步行前往${escapeRm.name}`;
      moveAlongPath(player, escapePt.x, escapePt.y, engine, dt, now, 1.0);
      return;
    }

    // Active Hunt Mode whenever kill/bomb cooldown is ready!
    if (engine.canPlayerKill(player, now)) {
      const visiblePrey = engine.players.filter(
        (o) =>
          o.alive &&
          !o.swallowedBy &&
          o.id !== player.id &&
          !isDuckRole(o.role) &&
          !(player.role === 'demolitionist' && o.bomb) &&
          canPlayerSeePoint(player, o.x, o.y, engine.lightsOut, closedDoors)
      );

      // Find a strictly safe isolated prey (FULL vision radius + margin + CCTV checked!)
      let isolated = visiblePrey.find((other) => isSafeDuckKill(player, other, engine, now));

      // Smart locked-room ambush: if alone with 1 prey in a side room and a hallway witness can see in, slam the door first!
      if (!isolated && engine.canDoorLock?.(now)) {
        const myRoom = getRoomAt(player.x, player.y);
        if (myRoom.id !== 'dining' && myRoom.id !== 'garden') {
          const sameRoomPrey = visiblePrey.filter((o) => getRoomAt(o.x, o.y).id === myRoom.id);
          if (sameRoomPrey.length === 1 && dist2D(player.x, player.y, sameRoomPrey[0].x, sameRoomPrey[0].y) < 260) {
            engine.triggerDoorLock(player, now);
            isolated = isSafeDuckKill(player, sameRoomPrey[0], engine, now) ? sameRoomPrey[0] : null;
          }
        }
      }

      if (isolated) {
        if (player.role === 'morphling' && engine.canMorph(player, now)) {
          engine.activateMorph(player, now);
        }
        player.statusText =
          player.role === 'demolitionist' ? `💣 贴身给 ${isolated.name} 埋弹` : `🔪 贴身猎杀 ${isolated.name}`;
        player.lastThought =
          player.role === 'demolitionist'
            ? `确认无目击，悄悄给落单的 ${isolated.name} 安放定时炸弹！`
            : `确认周围无目击者，锁定落单的 ${isolated.name}！`;
        const myRoom = getRoomAt(player.x, player.y);
        if (myRoom.id !== 'dining' && myRoom.id !== 'garden' && engine.canDoorLock?.(now)) {
          engine.triggerDoorLock(player, now);
        }
        if (dist2D(player.x, player.y, isolated.x, isolated.y) <= KILL_RANGE - 6) {
          if (!isSafeDuckKill(player, isolated, engine, now)) {
            player.lastThought = '⚠️ 刚冒出目击者，立刻收手装路过！';
            return;
          }
          const ok = engine.tryKill(player, isolated, now);
          if (ok) {
            ai.fleeAfterKillUntil = now + 6000;
            player.lastThought =
              player.role === 'demolitionist'
                ? `炸弹已埋下！立刻钻最近密道制造不在场证明！`
                : `得手了！立刻钻最近密道制造不在场证明！`;
          }
          return;
        }
        moveAlongPath(player, isolated.x, isolated.y, engine, dt, now, 1.05);
        return;
      }

      // Seeing grouped Geese? Cut the lights to break up vision!
      if (visiblePrey.length >= 2 && !engine.lightsOut && engine.canSabotage(now)) {
        engine.triggerLightsOut(player, now);
        player.lastThought = '好人抱团不敢当面动手，先拉停电制造落单机会！';
      }

      // Look for an actually isolated victim in another room using obstacle-free room anchors!
      if (!ai.roamTarget || dist2D(player.x, player.y, ai.roamTarget.x, ai.roamTarget.y) < 65 || now > ai.roamUntil) {
        const candidates = engine.players.filter(
          (o) => o.alive && !o.swallowedBy && o.id !== player.id && !isDuckRole(o.role)
        );
        const loners = candidates.filter(
          (c) =>
            !candidates.some(
              (o) => o.id !== c.id && dist2D(c.x, c.y, o.x, o.y) < 420
            )
        );
        const pool = loners.length ? loners : candidates;
        const pick = pool[Math.floor(Math.random() * pool.length)];
        const rm = pick ? getRoomAt(pick.x, pick.y) : ROOMS[Math.floor(Math.random() * ROOMS.length)];
        const anchor = getRoomAnchor(rm.name);
        ai.roamTarget = { x: anchor.x, y: anchor.y, roomName: rm.name };
        ai.roamUntil = now + 11000;
      }
      player.statusText = `🦊 绕开人群寻找落单：${ai.roamTarget.roomName}`;
      moveAlongPath(player, ai.roamTarget.x, ai.roamTarget.y, engine, dt, now, 0.98);
      return;
    }
  }

  // 2.5 Detective AI: wait until kills can actually happen (or bodies/screams appear), then inspect highest suspect!
  if (player.role === 'detective' && engine.canInspect(player, now)) {
    const visibleOthers = engine.players.filter(
      (o) =>
        o.alive &&
        !o.swallowedBy &&
        o.id !== player.id &&
        canPlayerSeePoint(player, o.x, o.y, engine.lightsOut, closedDoors)
    );
    if (visibleOthers.length) {
      const sorted = [...visibleOthers].sort(
        (a, b) => (player.suspectScores.get(b.name) || 0) - (player.suspectScores.get(a.name) || 0)
      );
      const top = sorted[0];
      const topScore = player.suspectScores.get(top.name) || 0;
      const actionOccurred = engine.bodies.length > 0 || Boolean(ai.heardSound) || topScore >= 20;
      const midRoundReady = now - engine.roamStartedAt >= (OPENING_KILL_LOCK_SEC + 10) * 1000;
      if (actionOccurred || midRoundReady) {
        player.statusText = `🔍 侦探贴近查验 ${top.name}`;
        if (dist2D(player.x, player.y, top.x, top.y) <= 122) {
          engine.inspectPlayer(player, top, now);
          return;
        }
        moveAlongPath(player, top.x, top.y, engine, dt, now, 1.02);
        return;
      }
    }
  }

  // 2.6 Pelican AI: solo neutral predator — swallow isolated players whole into belly (strict witness + margin + CCTV check)!
  if (player.role === 'pelican') {
    if (engine.canPelicanEat(player, now)) {
      const visiblePrey = engine.players.filter(
        (o) =>
          o.alive &&
          !o.swallowedBy &&
          o.id !== player.id &&
          canPlayerSeePoint(player, o.x, o.y, engine.lightsOut, closedDoors)
      );
      const freeOthersCount = engine.players.filter((o) => o.alive && !o.swallowedBy && o.id !== player.id).length;
      const isolated = visiblePrey.find(
        (prey) =>
          freeOthersCount <= 2 ||
          getKillWitnesses(player, prey, engine, now, 65).length === 0
      );
      if (isolated) {
        player.statusText = `🦅 锁定吞噬 ${isolated.name}`;
        if (dist2D(player.x, player.y, isolated.x, isolated.y) <= KILL_RANGE - 6) {
          engine.pelicanSwallow(player, isolated, now);
          return;
        }
        moveAlongPath(player, isolated.x, isolated.y, engine, dt, now, 1.05);
        return;
      }
      if (!ai.roamTarget || dist2D(player.x, player.y, ai.roamTarget.x, ai.roamTarget.y) < 65 || now > ai.roamUntil) {
        const curRoom = getRoomAt(player.x, player.y).name;
        // Fair hunt: follow own recent visual sightings first; otherwise patrol manor rooms without a coordinate radar.
        const recent = [...(ai.sightings || [])]
          .reverse()
          .find((s) => now - s.at < 25000 && s.room && s.room !== curRoom);
        const otherRooms = ROOMS.filter((r) => r.name !== curRoom);
        const targetRoomName =
          recent?.room || (otherRooms[Math.floor(Math.random() * otherRooms.length)] || ROOMS[0]).name;
        const anchor = getRoomAnchor(targetRoomName);
        ai.roamTarget = { x: anchor.x, y: anchor.y, roomName: targetRoomName };
        ai.roamUntil = now + 10000;
      }
      player.statusText = `🦅 寻找落单猎物：${ai.roamTarget.roomName}`;
      moveAlongPath(player, ai.roamTarget.x, ai.roamTarget.y, engine, dt, now, 0.98);
      return;
    }
  }

  // 3. Sheriff AI: strikes on 100% hard eyewitness proof (>= 95), OR in a 1v1 final duel (where the sole opponent is mathematically the last Duck/Pelican!)
  if (player.role === 'sheriff' && engine.canPlayerKill(player, now)) {
    const freeOthers = engine.players.filter((p) => p.alive && !p.swallowedBy && p.id !== player.id);
    const aliveNames = freeOthers.map((p) => p.name);
    const isDuel = freeOthers.length === 1;
    const provenKiller = isDuel ? freeOthers[0].name : player.getTopHardSuspect(aliveNames, 95);
    if (provenKiller) {
      const target = freeOthers.find(
        (p) =>
          p.name === provenKiller &&
          (isDuel || canPlayerSeePoint(player, p.x, p.y, engine.lightsOut, closedDoors))
      );
      if (target) {
        player.statusText = isDuel ? `⚔️ 1v1决斗：追捕 ${target.name}` : `⭐ 警长缉凶：追捕 ${target.name}`;
        if (dist2D(player.x, player.y, target.x, target.y) <= KILL_RANGE - 8) {
          engine.tryKill(player, target, now);
          return;
        }
        moveAlongPath(player, target.x, target.y, engine, dt, now, 1.05);
        return;
      }
    }
  }

  // 3.5 Heard nearby kill sound? Good Geese rush toward the sound to locate & report the body!
  if (ai.heardSound && ROLES[player.role].faction === 'goose') {
    if (now >= ai.heardSound.expiresAt || dist2D(player.x, player.y, ai.heardSound.x, ai.heardSound.y) < 95) {
      ai.heardSound = null;
    } else {
      player.statusText = `🔊 听见惨叫，赶往${ai.heardSound.roomName}查看`;
      moveAlongPath(player, ai.heardSound.x, ai.heardSound.y, engine, dt, now, 1.02);
      return;
    }
  }

  // 4. Lights out? Good geese rush to Electrical to restore power!
  if (engine.lightsOut && ROLES[player.role].faction === 'goose' && ai.seed % 2 === 0) {
    player.statusText = '⚡ 赶往配电室抢修电闸';
    if (dist2D(player.x, player.y, POWER_BOX.x, POWER_BOX.y) <= POWER_BOX.radius) {
      engine.progressPowerFix(player, dt, now);
      return;
    }
    moveAlongPath(player, POWER_BOX.x, POWER_BOX.y, engine, dt, now, 1.0);
    return;
  }

  // 5. Dodo AI: steadily shadow one player at a time for 8s (fixed jitter bug!)
  if (player.role === 'dodo') {
    const currentTarget = engine.players.find((p) => p.id === ai.followId && p.alive && !p.swallowedBy);
    if (!currentTarget || now > ai.roamUntil) {
      const others = engine.players.filter((p) => p.alive && !p.swallowedBy && p.id !== player.id);
      const pick = others[Math.floor(Math.random() * others.length)];
      if (pick) ai.followId = pick.id;
      ai.roamUntil = now + 8000;
    }
    const target = engine.players.find((p) => p.id === ai.followId && p.alive && !p.swallowedBy);
    if (target) {
      player.statusText = `🤡 鬼祟贴身尾随 ${target.name}`;
      if (dist2D(player.x, player.y, target.x, target.y) > 85) {
        moveAlongPath(player, target.x, target.y, engine, dt, now, 0.94);
      }
    }
    return;
  }

  // 6. Regular task execution (100% deterministic per tick — ZERO 30Hz random flips!)
  const isGooseRole = ROLES[player.role].faction === 'goose';
  const taskDoneSet = isGooseRole ? player.completedTasks : (ai.fakeDoneTasks ||= new Set());
  const pending = player.tasks.filter((tId) => !taskDoneSet.has(tId));
  const taskReady = now >= (ai.nextTaskAt || 0);
  if (taskReady && pending.length > 0) {
    const taskObj = TASKS.find((t) => t.id === pending[0]);
    if (taskObj) {
      if (dist2D(player.x, player.y, taskObj.x, taskObj.y) <= TASK_RANGE - 15) {
        player.doingTaskId = taskObj.id;
        player.statusText = `${taskObj.icon} ${taskObj.roomName}·${isGooseRole ? '' : '伪装'}${taskObj.label}`;
        if (isGooseRole) {
          engine.progressPlayerTask(player, taskObj, dt * 0.28, now);
        } else {
          if (!ai.fakeTaskUntil) ai.fakeTaskUntil = now + 4200;
          if (now >= ai.fakeTaskUntil) {
            taskDoneSet.add(taskObj.id);
            ai.fakeTaskUntil = 0;
            // Fake-task pace mirrors the geese's real rest so Ducks don't stand out by idling longer.
            ai.nextTaskAt = now + 7000 + Math.random() * 5000;
          }
        }
        return;
      }
      player.statusText = `🚶 前往${taskObj.roomName}做任务`;
      moveAlongPath(player, taskObj.x, taskObj.y, engine, dt, now, 0.94);
      return;
    }
  }

  // 6.5 Calm room inspection pause after arriving (prevents frantic nonstop spinning!)
  if (ai.pauseUntil && now < ai.pauseUntil) {
    return;
  }

  // 7. Calm patrol across manor rooms using guaranteed clear room anchors
  if (!ai.roamTarget || dist2D(player.x, player.y, ai.roamTarget.x, ai.roamTarget.y) < 55 || now > ai.roamUntil) {
    if (ai.roamTarget && dist2D(player.x, player.y, ai.roamTarget.x, ai.roamTarget.y) < 55) {
      ai.pauseUntil = now + 1800 + Math.random() * 1400;
      player.statusText = `👀 在${ai.roamTarget.roomName}观察动静`;
      ai.roamTarget = null;
      return;
    }
    const curRoom = getRoomAt(player.x, player.y).name;
    const otherRooms = ROOMS.filter((r) => r.name !== curRoom);
    const rm = otherRooms[Math.floor(Math.random() * otherRooms.length)] || ROOMS[0];
    const anchor = getRoomAnchor(rm.name);
    ai.roamTarget = { x: anchor.x, y: anchor.y, roomName: rm.name };
    ai.roamUntil = now + 13000;
  }
  player.statusText = `🧭 巡查：${ai.roamTarget.roomName || '庄园'}`;
  moveAlongPath(player, ai.roamTarget.x, ai.roamTarget.y, engine, dt, now, 0.9);
}
