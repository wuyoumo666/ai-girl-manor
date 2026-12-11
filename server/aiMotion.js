import {
  BELL_POINT,
  CRISIS_VALVES,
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
  KILL_COOLDOWN_SEC,
  KILL_RANGE,
  OPENING_KILL_LOCK_SEC,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  REPORT_RANGE,
  ROLES,
  TASK_RANGE,
  VENT_RANGE
} from '../shared/protocol.js';
import { getKillWitnesses, getPersonaTraits, isMorphSpotSafe, isSafeDuckKill, isSafeDuckVent } from './aiMemory.js';
import { stepAIRoamChat } from './aiRoamChat.js';
import {
  detectTacticalTrigger,
  triggerFastTacticalDecision
} from './aiTactical.js';
import { canPlayerSeeBody, canPlayerSeePoint, isWithinReach, dist2D, isSegmentClear } from './physics.js';

const WP_MAP = new Map(WAYPOINTS.map((w) => [w.id, w]));

function nearestWaypoint(x, y, closedDoors = []) {
  let best = WAYPOINTS[0];
  let bestScore = Infinity;
  for (const wp of WAYPOINTS) {
    const d = dist2D(x, y, wp.x, wp.y);
    const clear = isSegmentClear(x, y, wp.x, wp.y, PLAYER_RADIUS * 0.6, true, closedDoors);
    const score = clear ? d : d + 450;
    if (score < bestScore) {
      bestScore = score;
      best = wp;
    }
  }
  return best;
}

export function findPath2D(fx, fy, tx, ty, closedDoors = []) {
  if (isSegmentClear(fx, fy, tx, ty, PLAYER_RADIUS * 0.7, true, closedDoors)) {
    return [{ x: tx, y: ty }];
  }
  const start = nearestWaypoint(fx, fy, closedDoors);
  const goal = nearestWaypoint(tx, ty, closedDoors);
  if (start.id === goal.id) {
    if (closedDoors.length && !isSegmentClear(goal.x, goal.y, tx, ty, PLAYER_RADIUS * 0.6, true, closedDoors)) {
      return [];
    }
    return [{ x: goal.x, y: goal.y }, { x: tx, y: ty }];
  }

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
      // Respect locked manor doors so AIs detour around closed iron bars instead of head-butting them!
      if (closedDoors.length && !isSegmentClear(node.x, node.y, nb.x, nb.y, PLAYER_RADIUS * 0.5, true, closedDoors)) {
        continue;
      }
      const alt = best + dist2D(node.x, node.y, nb.x, nb.y);
      if (alt < (dist.get(nbId) ?? Infinity)) {
        dist.set(nbId, alt);
        prev.set(nbId, cur);
      }
    }
  }

  if (!prev.has(goal.id)) return [];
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
    isSegmentClear(fx, fy, chain[1].x, chain[1].y, PLAYER_RADIUS * 0.56, true, closedDoors)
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

function pickBombShout(player, victim, isSuspectTarget, secLeft, isSacrifice = false) {
  const name = victim?.name || '前面那位';
  if (isSacrifice) {
    return `💣 来不及了都闪开！我带炸弹往角落跑！`;
  }
  if (isSuspectTarget) {
    if (secLeft <= 3) return `💣 ${name}还有${secLeft}秒！刚就你贴的我，快接回去！！`;
    return `💣 卧槽${name}刚是不是你塞的雷！别跑接回去！！`;
  }
  if (secLeft <= 3) {
    return `💣 要炸了还有${secLeft}秒！${name}别跑啊救命！！`;
  }
  return `💣 救命我身上滴滴响炸弹！${name}快帮我接一下！！`;
}

function getPerceivedClosedDoors(player, engine, now) {
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  if (!closedDoors.length) return [];
  return closedDoors.filter((d) => {
    const cx = d.x + d.w / 2;
    const cy = d.y + d.h / 2;
    return (
      dist2D(player.x, player.y, cx, cy) <= 360 ||
      canPlayerSeePoint(player, cx, cy, engine.lightsOut)
    );
  });
}

function moveAlongPath(player, tx, ty, engine, dt, now, speedMult = 1) {
  const ai = player.ai;
  const visibleClosedDoors = getPerceivedClosedDoors(player, engine, now);
  const doorKey = visibleClosedDoors.map((d) => d.id).join(',');
  const doorsChanged = doorKey !== (ai.lastDoorKey || '');
  const goalShifted = !ai.goal || dist2D(ai.goal.x, ai.goal.y, tx, ty) > 72;
  const moved = goalShifted && (!ai.lastPathAt || now - ai.lastPathAt >= 260);
  let stuck = false;
  if (now - ai.lastStuckAt > 1400) {
    if (ai.lastPos && dist2D(player.x, player.y, ai.lastPos.x, ai.lastPos.y) < 10) stuck = true;
    ai.lastPos = { x: player.x, y: player.y };
    ai.lastStuckAt = now;
  }

  // Also check if the immediate next segment is now blocked by a newly slammed door!
  const nextSegBlocked =
    visibleClosedDoors.length > 0 &&
    ai.path.length > 0 &&
    !isSegmentClear(player.x, player.y, ai.path[0].x, ai.path[0].y, PLAYER_RADIUS * 0.5, true, visibleClosedDoors);

  if (!ai.path.length || moved || stuck || doorsChanged || nextSegBlocked) {
    ai.goal = { x: tx, y: ty };
    ai.lastPathAt = now;
    ai.lastDoorKey = doorKey;
    ai.path = findPath2D(player.x, player.y, tx, ty, visibleClosedDoors);
    if ((doorsChanged || nextSegBlocked) && visibleClosedDoors.length > 0) {
      if (ai.path.length > 0 && nextSegBlocked) {
        player.statusText = '🚪 门被锁住了！立刻改道绕行';
        if (!ai.lastDoorReactAt || now - ai.lastDoorReactAt > 8000) {
          ai.lastDoorReactAt = now;
          engine.setPlayerBubble?.(player, '🚪 门被锁了，绕路走！', now, 2800);
        }
      } else if (!ai.path.length) {
        player.statusText = '🔒 门被锁死了，先戒备等开锁';
        if (!ai.lastDoorReactAt || now - ai.lastDoorReactAt > 8000) {
          ai.lastDoorReactAt = now;
          engine.setPlayerBubble?.(player, '🔒 门被反锁了！', now, 3000);
        }
        return false;
      }
    }
  }
  if (!ai.path.length) return false;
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

function recordSharedMovement(player, other, seenName, room, previous, now) {
  const prior = previous?.get(other.id);
  let steps = 0;
  if (prior?.name === seenName && now - prior.at <= 2000) {
    const dx = player.x - prior.x, dy = player.y - prior.y;
    const ox = other.x - prior.otherX, oy = other.y - prior.otherY;
    if (Math.hypot(dx, dy) >= PLAYER_RADIUS && Math.hypot(ox, oy) >= PLAYER_RADIUS && dx * ox + dy * oy > 0) {
      steps = prior.steps + 1;
    }
  }
  player.ai.coTravelSegment.set(other.id, { name: seenName, x: player.x, y: player.y, otherX: other.x, otherY: other.y, at: now, steps });
  const best = player.ai.coTravelCounts.get(seenName) || 0;
  if (steps <= best) return;
  player.ai.coTravelCounts.set(seenName, steps);
  if (steps === 4 && ROLES[player.role].faction === 'goose') {
    player.addClue(`我在${room}与${seenName}同行过一段，分开后的路线未知`, seenName, -14, now);
  }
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
  if (!ai.spottedFakeOf) ai.spottedFakeOf = new Set();
  if (!ai.lastSightingReal) ai.lastSightingReal = new Map();
  if (!ai.closeContacts) ai.closeContacts = [];
  ai.closeContacts = ai.closeContacts.filter((c) => now - c.at <= 5000);
  const previous = ai.coTravelSegment;
  ai.coTravelSegment = new Map();
  const visibleBodies = engine.bodies.filter((b) => canPlayerSeeBody(player, b, engine.lightsOut, closedDoors));

  // First pass: gather everyone currently in direct vision so we can spot simultaneous twins / own double!
  const visibleEntries = [];
  const nameCounts = new Map();
  for (const other of engine.players) {
    if (!other.alive || other.swallowedBy || other.id === player.id) continue;
    if (!canPlayerSeePoint(player, other.x, other.y, engine.lightsOut, closedDoors)) continue;
    const disp = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(other, now) : { name: other.name };
    const seenName = disp.name;
    const rName = getRoomAt(other.x, other.y).name;
    visibleEntries.push({ other, seenName, rName });
    nameCounts.set(seenName, (nameCounts.get(seenName) || 0) + 1);
  }

  // Real-time Morphling awareness: seeing two identical people at once OR seeing your own double!
  if (!isDuckRole(player.role)) {
    for (const [seenName, cnt] of nameCounts.entries()) {
      if (cnt >= 2 && !ai.spottedFakeOf.has(seenName)) {
        ai.spottedFakeOf.add(seenName);
        const twins = visibleEntries.filter((v) => v.seenName === seenName);
        const twinRoom = twins[0]?.rName || myRoom;
        player.addClue(
          `🚨 在「${twinRoom}」同屏亲眼看见两个【${seenName}】！场上确定有变形鸭冒充${seenName}，别盲投${seenName}！`,
          null,
          0,
          now,
          true
        );
        player.lastThought = `😱 怎么同时出现两个 ${seenName}？！场上肯定有变形鸭在冒充 ${seenName}！`;
        const curSc = player.suspectScores.get(seenName) || 0;
        if (curSc > 0) player.suspectScores.set(seenName, Math.max(0, curSc - 45));

        // Fair 1st-person deduction: if we were ALREADY walking with one of the two, the sudden newcomer is 100% the fake!
        const prevSeen = ai.lastSightingReal.get(seenName);
        const knownReal = twins.find(
          (t) =>
            previous?.has(t.other.id) ||
            (prevSeen && prevSeen.realId === t.other.id && now - prevSeen.at <= 3000)
        );
        const imposter =
          knownReal && twins.filter((t) => t.other.id !== knownReal.other.id).length === 1
            ? twins.find((t) => t.other.id !== knownReal.other.id)
            : null;

        let bubble = `😱 怎么同时有两个${seenName}！有变形鸭！`;
        if (ai.tactical && !ai.tactical.fromWhisper) {
          if (player.role === 'sheriff') {
            if (imposter && engine.canPlayerKill?.(player, now)) {
              ai.tactical.action = 'strike';
              ai.tactical.targetId = imposter.other.id;
              ai.tactical.targetName = seenName;
              ai.tactical.expiresAt = now + 9000;
              bubble = `⚔️ 你跟我一路同行，对面那个后来的假${seenName}站住！`;
            } else {
              ai.tactical.action = 'follow';
              ai.tactical.targetId = twins[0].other.id;
              ai.tactical.minDist = 155;
              ai.tactical.statusText = `👀 盯紧两个${seenName}，等变形鸭现原形立刻拔刀！`;
              ai.tactical.expiresAt = now + 10000;
              bubble = `👀 两个${seenName}！别乱跑，等假货现原形我就拔刀！`;
            }
          } else {
            const threat = imposter || twins[0];
            ai.tactical.action = 'avoid';
            ai.tactical.targetId = threat.other.id;
            ai.tactical.statusText = `🏃 撞见两个${seenName}，先拉开距离防变形鸭！`;
            ai.tactical.expiresAt = now + 5500;
            bubble = `😱 两个${seenName}！有变形鸭快撤！`;
          }
        }
        if (!ai.lastTwinAlertAt || now - ai.lastTwinAlertAt > 7000) {
          ai.lastTwinAlertAt = now;
          engine.setPlayerBubble?.(player, bubble, now, 4200);
        }
      }
    }
  }

  for (const { other, seenName, rName } of visibleEntries) {
    // Seeing someone wearing YOUR OWN face is 100% proof a Morphling is framing you!
    if (seenName === player.name) {
      if (!isDuckRole(player.role) && !ai.spottedFakeOf.has(player.name)) {
        ai.spottedFakeOf.add(player.name);
        player.addClue(
          `🚨 在「${rName}」亲眼撞见假冒我(${player.name})的变形鸭！场上确定有变形鸭顶着我的脸，谁说见我作案都是在嫁祸！`,
          null,
          0,
          now,
          true
        );
        player.lastThought = `😱 居然有人变身成我的样子(${player.name})！快记下来防背锅！`;
        let ownBubble = `😱 怎么有个假${player.name}！场上有变形鸭！`;
        if (ai.tactical && !ai.tactical.fromWhisper) {
          if (player.role === 'sheriff' && engine.canPlayerKill?.(player, now)) {
            ai.tactical.action = 'strike';
            ai.tactical.targetId = other.id;
            ai.tactical.targetName = `假${player.name}`;
            ai.tactical.expiresAt = now + 9000;
            ownBubble = `⚔️ 居然敢顶我的脸！当场拔刀正法！`;
          } else {
            ai.tactical.action = 'avoid';
            ai.tactical.targetId = other.id;
            ai.tactical.statusText = `🏃 有人顶着我的脸！远离假${player.name}！`;
            ai.tactical.expiresAt = now + 6000;
            ownBubble = `😱 有人顶着我的脸！是变形鸭快跑！`;
          }
        }
        if (!ai.lastTwinAlertAt || now - ai.lastTwinAlertAt > 7000) {
          ai.lastTwinAlertAt = now;
          engine.setPlayerBubble?.(player, ownBubble, now, 4500);
        }
      }
      continue;
    }

    // Detect impossible cross-map clone sighting (two distinct real bodies displaying the same seat within 6s!)
    const prevReal = ai.lastSightingReal.get(seenName);
    if (
      !isDuckRole(player.role) &&
      prevReal &&
      prevReal.realId !== other.id &&
      now - prevReal.at <= 6500 &&
      dist2D(prevReal.x, prevReal.y, other.x, other.y) > (now - prevReal.at) * 0.26 + 340 &&
      !ai.spottedFakeOf.has(seenName)
    ) {
      ai.spottedFakeOf.add(seenName);
      player.addClue(
        `🚨 刚在${prevReal.room}见过${seenName}，转眼又在${rName}撞见${seenName}！场上疑似有变形鸭冒充${seenName}！`,
        null,
        0,
        now,
        true
      );
      player.lastThought = `🤨 刚在${prevReal.room}见${seenName}，怎么${rName}也有个${seenName}？肯定有变形鸭！`;
      if (!ai.lastTwinAlertAt || now - ai.lastTwinAlertAt > 7000) {
        ai.lastTwinAlertAt = now;
        engine.setPlayerBubble?.(player, `🤨 刚在${prevReal.room}见${seenName}，这怎么又有？`, now, 4200);
      }
    }
    ai.lastSightingReal.set(seenName, { realId: other.id, room: rName, x: other.x, y: other.y, at: now });
    // Fair 1st-person close contact log (used if a bomb arms 1.8s later on this player!)
    if (dist2D(player.x, player.y, other.x, other.y) <= 170) {
      ai.closeContacts.push({ name: seenName, at: now });
      if (ai.closeContacts.length > 10) ai.closeContacts.shift();
    }

    // Track sustained co-travel so paired players genuinely remember walking together as mutual alibi!
    if (rName === myRoom && dist2D(player.x, player.y, other.x, other.y) <= 270) {
      recordSharedMovement(player, other, seenName, rName, previous, now);
    }
    // Record timestamped room sighting for automatic Round-Table lie detection!
    if (!ai.sightings) ai.sightings = [];
    const lastS = ai.sightings.at(-1);
    if (!lastS || lastS.name !== seenName || lastS.room !== rName || now - lastS.at > 4000) {
      ai.sightings.push({ name: seenName, room: rName, at: now });
      if (ai.sightings.length > 24) ai.sightings.shift();
    }
    if (other.lastVentedAt > 0 && other.lastVentedAt > now - 450) {
      // Duck teammates NEVER treat their own partner venting as an enemy hard clue!
      // Tight 450ms hatch-closing window prevents latecomers arriving 2–3s later from getting phantom vent catches!
      if (isDuckRole(player.role) && isDuckRole(other.role)) continue;
      player.addClue(`亲眼看见 ${seenName} 在 ${rName} 钻地下密道（实锤坏鸭）`, seenName, 95, now);
      continue;
    }

    const nearBody = visibleBodies.find((b) => dist2D(other.x, other.y, b.x, b.y) < 190);
    if (!ai.seenOutsideBody) ai.seenOutsideBody = new Set();
    for (const b of visibleBodies) {
      if (dist2D(other.x, other.y, b.x, b.y) >= 200) {
        ai.seenOutsideBody.add(`${other.id}:${b.id}`);
      }
    }
    if (nearBody) {
      if (isDuckRole(player.role) && isDuckRole(other.role)) continue;
      // Never tell the killer themselves (or an eyewitness who just watched the kill happen!) that they "stumbled on the corpse together"!
      const alreadyKnowsKill =
        nearBody.killerId === player.id ||
        (player.hardClues || []).some(
          (c) =>
            c.text.includes(nearBody.victimName) &&
            /当面拔刀正法了|当面杀了|一刀杀了|亲手刀杀|亲手刀掉了/.test(c.text)
        );
      if (alreadyKnowsKill) continue;
      // Distinguish "we walked in TOGETHER and discovered the body together" from "caught someone already hovering over the body"!
      // Only use active/recent co-travel segments (NOT whole-round coTravelCounts, so an ex-buddy who split off & killed is still caught!).
      const wasWalkingTogether =
        (ai.coTravelSegment?.get(other.id)?.steps || 0) >= 1 ||
        (previous?.get(other.id)?.steps || 0) >= 1;
      const sawArriveFromOutside = ai.seenOutsideBody.has(`${other.id}:${nearBody.id}`);
      const cameTogether =
        dist2D(player.x, player.y, other.x, other.y) <= 240 && (wasWalkingTogether || sawArriveFromOutside);

      if (cameTogether) {
        player.addClue(
          `在 ${nearBody.roomName} 和 ${seenName} 一起走过来共同发现了 ${nearBody.victimName} 倒地（${seenName}是跟我一起赶到现场的，不是先守在尸体旁的凶手）`,
          seenName,
          -8,
          now
        );
        continue;
      }
      // Suspicious clue for Round-Table discussion, NOT hard kill proof (could be an innocent Goose walking up to report!)
      const locText =
        rName === nearBody.roomName
          ? `在 ${nearBody.roomName} 撞见 ${seenName} 已经站在 ${nearBody.victimName} 倒地现场旁边！`
          : `在 ${rName} 靠近 ${nearBody.roomName} 门口撞见 ${seenName} 站在 ${nearBody.victimName}（倒在${nearBody.roomName}）旁边！`;
      player.addClue(locText, seenName, 40, now);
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

function shouldBreakFollowCycle(player, engine, now) {
  let cur = player;
  const seen = new Set([player.id]);
  let minId = player.id;
  for (let i = 0; i < 6; i++) {
    const tac = cur?.ai?.tactical;
    if (!tac || tac.action !== 'follow' || !tac.targetId || now >= (tac.expiresAt || 0)) return false;
    const next = engine.players.find((p) => p.id === tac.targetId && p.alive && !p.swallowedBy);
    if (!next) return false;
    if (next.id === player.id) return player.id === minId;
    if (seen.has(next.id)) return false;
    seen.add(next.id);
    if (next.id < minId) minId = next.id;
    cur = next;
  }
  return false;
}

function setWhisperFeedback(player, message) {
  if (!player?.coachWhisper || player.coachWhisper.scope !== 'roam') return;
  player.coachWhisper.ack = `🎧 ${message}`;
}

function executeTacticalOrder(player, engine, dt, now) {
  const tac = player.ai.tactical;
  if (!tac?.action || tac.action === 'continue' || now >= tac.expiresAt) return false;

  if (tac.action === 'investigate_sound' && player.ai.heardSound) {
    const hs = player.ai.heardSound;
    player.statusText = `🔊 循声前往${hs.roomName}排查`;
    if (player.coachWhisper?.scope === 'roam') {
      setWhisperFeedback(player, `听到${hs.roomName}方向惨叫，先去查看`);
    }
    if (dist2D(player.x, player.y, hs.x, hs.y) < 95 || now >= hs.expiresAt) {
      if (player.coachWhisper?.scope === 'roam') {
        setWhisperFeedback(player, `已排查${hs.roomName}惨叫方向`);
      }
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
      if (tac.fromWhisper) setWhisperFeedback(player, `已抵达${rm.name}并完成查看`);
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

  if (tac.action === 'fire_crisis' && isDuckRole(player.role)) {
    engine.triggerFireCrisis(player, now);
    tac.action = null;
    return false;
  }

  if (tac.action === 'door_lock' && isDuckRole(player.role)) {
    engine.triggerDoorLock(player, now);
    tac.action = null;
    return false;
  }

  if (tac.action === 'morph' && player.role === 'morphling') {
    const preferredId = tac.targetId || null;
    if (engine.canMorph(player, now, preferredId)) {
      if (isMorphSpotSafe(player, engine, now)) {
        engine.activateMorph(player, now, preferredId);
        tac.action = null;
        return true;
      }
      // NEVER morph right in front of witnesses! Duck into a quieter adjacent room first!
      const curRoom = getRoomAt(player.x, player.y).name;
      const quietRm =
        ROOMS.find((r) => r.name !== curRoom && r.id !== 'dining' && r.id !== 'electrical') ||
        ROOMS.find((r) => r.name !== curRoom) ||
        ROOMS[0];
      const anchor = getRoomAnchor(quietRm.name);
      player.statusText = `🎭 避开视线去${quietRm.name}隐蔽变身`;
      player.lastThought = '⚠️ 眼前有人盯着不能当面变身，先找个无人的角落再变！';
      moveAlongPath(player, anchor.x, anchor.y, engine, dt, now, 1.04);
      return true;
    }
    const sampleTgt =
      (preferredId && engine.players.find((p) => p.id === preferredId && p.alive && !p.swallowedBy && !isDuckRole(p.role))) ||
      engine.players
        .filter((p) => p.alive && !p.swallowedBy && p.id !== player.id && !isDuckRole(p.role))
        .sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y))[0];
    if (!sampleTgt) {
      tac.action = null;
      return false;
    }
    player.statusText = `🧠 靠近 ${sampleTgt.name} 记住样貌`;
    if (dist2D(player.x, player.y, sampleTgt.x, sampleTgt.y) > 165) {
      moveAlongPath(player, sampleTgt.x, sampleTgt.y, engine, dt, now, 1.02);
    }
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
    // Official rule: cannot ring emergency bell while sabotage is active or out of uses!
    if (engine.fireCrisis) {
      tac.action = 'fix_crisis';
      return false;
    }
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

  if (tac.action === 'fix_crisis' && engine.fireCrisis) {
    const openValves = CRISIS_VALVES.filter((v) => !engine.fireCrisis.valves?.[v.id]?.fixed);
    if (!openValves.length) {
      tac.action = null;
      return false;
    }
    const targetValve =
      openValves.find((v) => v.roomName === tac.roomName) ||
      [...openValves].sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y))[0];
    player.statusText = `🔥 赶往${targetValve.roomName}关闭${targetValve.label}`;
    if (player.ai.lastCrisisShoutAt !== engine.fireCrisis.startedAt) {
      player.ai.lastCrisisShoutAt = engine.fireCrisis.startedAt;
      if (ROLES[player.role].faction === 'goose' && !player.bubbleText) {
        const other = CRISIS_VALVES.find((v) => v.id !== targetValve.id && !engine.fireCrisis.valves?.[v.id]?.fixed);
        const seatIdx = Math.max(0, Number(String(player.name || '').replace(/\D/g, '')) || 0);
        const dualLines = other
          ? [
              `🔥 着火了！我去${targetValve.roomName}关阀，${other.roomName}谁赶紧去！`,
              `🔥 庄园着火啦！我先冲${targetValve.roomName}，快分个人去${other.roomName}！`,
              `🔥 怎么着火了！${targetValve.roomName}这头交给我，别全挤一边！`,
              `🔥 失火了！我赶去${targetValve.roomName}拧阀，${other.roomName}有人管没？`,
              `🔥 着火别慌，我往${targetValve.roomName}跑，赶紧两边一起关阀！`
            ]
          : [
              `🔥 着火只剩${targetValve.roomName}最后一个阀了，我冲！`,
              `🔥 就差${targetValve.roomName}着火阀了，马上关掉！`
            ];
        const shout = dualLines[(seatIdx + (engine.roundNumber || 0)) % dualLines.length];
        engine.setPlayerBubble?.(player, shout, now, 3800);
      }
    }
    if (dist2D(player.x, player.y, targetValve.x, targetValve.y) <= targetValve.radius) {
      const done = engine.progressCrisisValve(player, targetValve.id, dt, now);
      if (done && tac.fromWhisper) {
        setWhisperFeedback(player, `已关闭${targetValve.roomName}${targetValve.label}`);
      }
      return true;
    }
    moveAlongPath(player, targetValve.x, targetValve.y, engine, dt, now, 1.06);
    return true;
  }

  if (tac.action === 'fix_power' && engine.lightsOut) {
    player.statusText = '⚡ 赶往配电室抢修电闸';
    if (player.ai.lastPowerShoutAt !== engine.lightsOutAt) {
      player.ai.lastPowerShoutAt = engine.lightsOutAt;
      if (ROLES[player.role].faction === 'goose' && !player.bubbleText) {
        const seatIdx = Math.max(0, Number(String(player.name || '').replace(/\D/g, '')) || 0);
        const powerLines = [
          '⚡ 停电了！别落单，谁跟我去配电室！',
          '⚡ 咋突然停电啦？先抱团往配电室摸！',
          '⚡ 又停电了，灯黑别乱跑，我去拉闸！',
          '⚡ 坏了停电了！小心黑灯被刀，一起去修电！',
          '⚡ 停电视野好小，我先冲配电室，旁边有人跟我走！'
        ];
        engine.setPlayerBubble?.(player, powerLines[(seatIdx + (engine.roundNumber || 0)) % powerLines.length], now, 3600);
      }
    }
    if (dist2D(player.x, player.y, POWER_BOX.x, POWER_BOX.y) <= POWER_BOX.radius) {
      engine.progressPowerFix(player, dt, now);
      if (!engine.lightsOut && tac.fromWhisper) {
        setWhisperFeedback(player, '已赶到配电室并修好电闸');
      }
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
    if (isWithinReach(player, target, 122, engine.getClosedDoors(now))) {
      engine.inspectPlayer(player, target, now);
      tac.action = null;
      return true;
    }
    moveAlongPath(player, target.x, target.y, engine, dt, now, 1.04);
    return true;
  }

  if (tac.action === 'pelican_eat' && player.role === 'pelican' && engine.canPelicanEat(player, now)) {
    const freeOthers = engine.players.filter((o) => o.alive && !o.swallowedBy && o.id !== player.id).length;
    const safeEat = freeOthers <= 2 || getKillWitnesses(player, target, engine, now).length === 0;
    if (!safeEat) {
      if (tac.fromWhisper) {
        player.statusText = `🦅 尾随 ${target.name} 等待落单吞噬`;
        if (dist2D(player.x, player.y, target.x, target.y) > 170) {
          moveAlongPath(player, target.x, target.y, engine, dt, now, 0.96);
        }
        return true;
      }
      tac.action = null;
      player.statusText = '🦅 附近有目击者，忍住不张嘴';
      player.lastThought = `⚠️ ${target.name} 旁边有目击者，绝不当面吞人暴露鹈鹕身份！`;
      return false;
    }
    player.statusText = `🦅 张嘴冲向 ${target.name} 吞噬`;
    if (isWithinReach(player, target, KILL_RANGE - 6, engine.getClosedDoors(now))) {
      if (!tac.fromWhisper && freeOthers > 2 && getKillWitnesses(player, target, engine, now).length > 0) {
        tac.action = null;
        return false;
      }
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
    // Live arrival witness guard: even if an LLM started chasing an isolated prey 2s ago, abort if witnesses just walked in!
    if (isDuckRole(player.role) && !isSafeDuckKill(player, target, engine, now)) {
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
    const rawDispTarget = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, now).name : target.name;
    const dispTarget = target.id !== player.id && rawDispTarget === player.name ? `假${player.name}` : rawDispTarget;
    player.statusText = player.role === 'demolitionist' ? `💣 贴近给 ${dispTarget} 埋定时炸弹` : `🔪 贴近锁定 ${dispTarget}`;
    if (isWithinReach(player, target, KILL_RANGE - 6, engine.getClosedDoors(now))) {
      const ok = engine.tryKill(player, target, now);
      if (ok && isDuckRole(player.role)) player.ai.fleeAfterKillUntil = now + 6000;
      tac.action = null;
      return true;
    }
    moveAlongPath(player, target.x, target.y, engine, dt, now, 1.06);
    return true;
  }

  if (tac.action === 'follow') {
    if (shouldBreakFollowCycle(player, engine, now)) {
      tac.action = null;
      tac.statusText = '';
      tac.minDist = 0;
      return false;
    }
    const rawDispTarget = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, now).name : target.name;
    const dispTarget = target.id !== player.id && rawDispTarget === player.name ? `假${player.name}` : rawDispTarget;
    const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
    const curRoom = getRoomAt(player.x, player.y).name;
    const dToTarget = dist2D(player.x, player.y, target.x, target.y);
    if (tac.fromWhisper && dToTarget > 480 && !canPlayerSeePoint(player, target.x, target.y, engine.lightsOut, closedDoors)) {
      setWhisperFeedback(player, `在${curRoom}跟丢了 ${dispTarget}，先在附近搜寻`);
    } else if (tac.fromWhisper && dToTarget <= 150) {
      setWhisperFeedback(player, `已在${curRoom}跟紧 ${dispTarget}`);
    }
    player.statusText = tac.statusText || `🤝 与 ${dispTarget} 结伴同行`;
    // Hysteresis prevents rapid start/stop jitter right on the follow radius boundary!
    const baseDist = tac.minDist || 78;
    const stopDist = Math.max(54, baseDist - 8);
    const startDist = baseDist + 22;
    if (dToTarget > startDist) player.ai.isFollowingStep = true;
    else if (dToTarget <= stopDist) player.ai.isFollowingStep = false;
    if (player.ai.isFollowingStep) {
      moveAlongPath(player, target.x, target.y, engine, dt, now, 0.98);
    }
    return true;
  }

  if (tac.action === 'avoid') {
    const rawDispTarget = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, now).name : target.name;
    const dispTarget = target.id !== player.id && rawDispTarget === player.name ? `假${player.name}` : rawDispTarget;
    player.statusText = tac.statusText || `🏃 主动远离 ${dispTarget}`;
    const curRoom = getRoomAt(player.x, player.y).name;
    if (tac.fromWhisper && dist2D(player.x, player.y, target.x, target.y) > 340) {
      setWhisperFeedback(player, `已在${curRoom}与 ${dispTarget} 拉开安全距离`);
    }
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

  // 0. TOP PRIORITY: Carrying an armed Demolitionist timed bomb -> human-like hot-potato reaction!
  // Prefer chasing whoever just brushed past us (likely the planter) to slap the bomb back while yelling!
  if (player.bomb && now >= player.bomb.armedAt) {
    const secLeft = Math.max(1, Math.ceil((player.bomb.explodesAt - now) / 1000));
    const candidates = engine.players
      .filter((o) => o.alive && !o.swallowedBy && o.id !== player.id && !o.bomb)
      .sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y));
    const nonMate = isDuckRole(player.role) ? candidates.filter((o) => !isDuckRole(o.role)) : candidates;
    const suspectNames = new Set(ai.bombSuspectNames || []);
    const suspectTarget = nonMate.find(
      (o) => suspectNames.has(o.name) && dist2D(player.x, player.y, o.x, o.y) <= 620
    );
    const freshTarget = nonMate.find(
      (o) =>
        o.id !== player.bomb.prevHolderId &&
        (secLeft > 3 ? dist2D(player.x, player.y, o.x, o.y) < 920 : dist2D(player.x, player.y, o.x, o.y) < 420)
    );
    const victim = suspectTarget || freshTarget || nonMate[0] || candidates[0];
    if (victim) {
      const isSuspectTarget = Boolean(suspectTarget && victim.id === suspectTarget.id);
      const loyalSacrifice =
        !isSuspectTarget &&
        ROLES[player.role].faction === 'goose' &&
        secLeft <= 2 &&
        getPersonaTraits(player).loyal &&
        (player.suspectScores.get(victim.name) || 0) <= -12;

      if (!ai.lastBombShoutAt || now - ai.lastBombShoutAt >= 2300) {
        ai.lastBombShoutAt = now;
        engine.setPlayerBubble?.(
          player,
          pickBombShout(player, victim, isSuspectTarget, secLeft, loyalSacrifice),
          now,
          2400
        );
      }

      if (loyalSacrifice) {
        player.statusText = `💣 来不及了！带弹远离信任搭档 ${victim.name}`;
        const farRoom = ROOMS.reduce((best, r) => {
          const a = getRoomAnchor(r.name);
          const ba = getRoomAnchor(best.name);
          return dist2D(a.x, a.y, victim.x, victim.y) > dist2D(ba.x, ba.y, victim.x, victim.y) ? r : best;
        }, ROOMS[0]);
        const pt = getRoomAnchor(farRoom.name);
        moveAlongPath(player, pt.x, pt.y, engine, dt, now, 1.12);
        return;
      }

      player.statusText = isSuspectTarget
        ? `💣 倒计时${secLeft}s！追杀嫌疑人 ${victim.name} 反手还雷`
        : `💣 炸弹倒计时${secLeft}s！狂奔传给 ${victim.name}`;
      if (isWithinReach(player, victim, 94, engine.getClosedDoors(now))) {
        engine.tryPassBomb(player, victim, now);
        return;
      }
      moveAlongPath(player, victim.x, victim.y, engine, dt, now, 1.12);
      return;
    }
  }

  // 0.2 Bomb Escape Reflex:
  // (a) Planter / passer / witness of bomb handoff sprints away while bomb carrier is nearby (<= 520px);
  // (b) Duck teammates legally see armed bombs and flee (<= 380px);
  // (c) Nearby bystanders within clear sight & close hearing (<= 280px) hear the ticking bomb and scatter!
  const closedDoorsNow = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  let bombThreat = null;
  let fleeSpeed = 1.14;
  let fleeLabel = '';
  if (!player.bomb) {
    if (ai.fleeBombUntil && now < ai.fleeBombUntil) {
      const known = engine.players.find(
        (o) => o.id === ai.fleeBombFromId && o.alive && !o.swallowedBy && o.bomb && dist2D(player.x, player.y, o.x, o.y) <= 540
      );
      if (known) {
        bombThreat = known;
        fleeSpeed = 1.14;
        fleeLabel = `🏃 刚甩掉炸弹，全速远离 ${known.name}！`;
      }
    }
    if (!bombThreat) {
      const armedCarriers = engine.players
        .filter((o) => o.alive && !o.swallowedBy && o.id !== player.id && o.bomb && now >= o.bomb.armedAt)
        .sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y));
      for (const carrier of armedCarriers) {
        const d = dist2D(player.x, player.y, carrier.x, carrier.y);
        const canSee = canPlayerSeePoint(player, carrier.x, carrier.y, engine.lightsOut, closedDoorsNow);
        if (isDuckRole(player.role) && d <= 380 && canSee) {
          bombThreat = carrier;
          fleeSpeed = 1.14;
          fleeLabel = `🏃 看见定时炸弹，火速远离 ${carrier.name}！`;
          break;
        }
        if (d <= 280 && canSee) {
          bombThreat = carrier;
          fleeSpeed = 1.06;
          fleeLabel = `😱 听见 ${carrier.name} 身上炸弹滴答响，快跑！`;
          ai.fleeBombFromId = carrier.id;
          ai.fleeBombUntil = Math.min(carrier.bomb.explodesAt, now + 4500);
          if (!ai.lastBombPanicAt || now - ai.lastBombPanicAt > 4200) {
            ai.lastBombPanicAt = now;
            const panicLines = [
              `😱 卧槽${carrier.name}身上在响炸弹！别追我啊！！`,
              `😱 救命${carrier.name}带雷冲过来了！快散开！！`,
              `😱 ${carrier.name}别往这边跑，要炸了！！`
            ];
            engine.setPlayerBubble?.(player, panicLines[Math.floor(Math.random() * panicLines.length)], now, 3000);
          }
          break;
        }
      }
    }
  }
  if (bombThreat && !player.bomb) {
    const perceivedDoors = getPerceivedClosedDoors(player, engine, now);
    const awayX = player.x - bombThreat.x;
    const awayY = player.y - bombThreat.y;
    const awayLen = Math.hypot(awayX, awayY) || 1;
    let bestAnchor = null;
    let bestScore = -Infinity;
    for (const r of ROOMS) {
      const pt = getRoomAnchor(r.name);
      const path = findPath2D(player.x, player.y, pt.x, pt.y, perceivedDoors);
      if (!path.length) continue;
      const step = path[0];
      const sx = step.x - player.x;
      const sy = step.y - player.y;
      const sLen = Math.hypot(sx, sy) || 1;
      // Strongly prefer escape routes whose immediate first step moves AWAY from the bomb carrier, never straight into them!
      const awayDot = (sx * awayX + sy * awayY) / (sLen * awayLen);
      const score = dist2D(bombThreat.x, bombThreat.y, pt.x, pt.y) + awayDot * 1200;
      if (score > bestScore) {
        bestScore = score;
        bestAnchor = pt;
      }
    }
    const escapePt = bestAnchor || getRoomAnchor(ROOMS[0].name);
    player.statusText = fleeLabel || `🏃 远离定时炸弹 ${bombThreat.name}！`;
    moveAlongPath(player, escapePt.x, escapePt.y, engine, dt, now, fleeSpeed);
    return;
  }

  // 0.5 Non-blocking fast tactical reflex + proximity banter chat
  const trigger = detectTacticalTrigger(player, engine, now);
  if (trigger) triggerFastTacticalDecision(player, engine, trigger, now);
  stepAIRoamChat(player, engine, now);

  // 1. Check visible bodies (respecting walls, lights, locked doors, AND Professional Killer hidden bodies!)
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const visibleBody = engine.bodies.find((b) => canPlayerSeeBody(player, b, engine.lightsOut, closedDoors));
  if (visibleBody) {
    if (player.role === 'dodo') {
      // Dodo alternates between: (A) rushing to report corpse to impersonate a Wolf triggering Canadian auto-report!
      // and (B) dancing suspiciously beside the corpse so a passerby catches them hovering!
      if (player.ai.playbook?.dodoReportBluff) {
        if (isWithinReach(player, visibleBody, REPORT_RANGE, closedDoors)) {
          engine.reportBody(player, visibleBody, now);
          return;
        }
        player.statusText = `🃏 抢先报尸装作刀中加拿大骗票！`;
        moveAlongPath(player, visibleBody.x, visibleBody.y, engine, dt, now, 1.05);
        return;
      }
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
      if (isWithinReach(player, visibleBody, REPORT_RANGE, closedDoors)) {
        engine.reportBody(player, visibleBody, now);
        return;
      }
      moveAlongPath(player, visibleBody.x, visibleBody.y, engine, dt, now, 1.05);
      return;
    }
  }

  // 1.2 Active verifiable keeper commitment ("在门口等我" / "你做任务，我放风"):
  // Explicit priority ABOVE ordinary patrol, chat-sync goto, and (for loyal keepers) distant screams!
  const activeCm = engine.getActiveKeeperCommitment?.(player.id);
  if (activeCm && ROLES[player.role].faction === 'goose') {
    const traits = getPersonaTraits(player);
    const hasCoachWhisper = Boolean(ai.tactical?.fromWhisper && now < (ai.tactical?.expiresAt || 0));
    const hasActiveScream = Boolean(ai.heardSound && now < ai.heardSound.expiresAt);
    const distractedByScream = Boolean(!traits.loyal && hasActiveScream);
    if (!hasCoachWhisper && !distractedByScream) {
      const req = engine.players.find((o) => o.id === activeCm.requesterId && o.alive && !o.swallowedBy);
      const anchor =
        req && getRoomAt(req.x, req.y).name === activeCm.roomName
          ? { x: req.x, y: req.y }
          : getRoomAnchor(activeCm.roomName);
      const curRoom = getRoomAt(player.x, player.y).name;
      const dAnchor = dist2D(player.x, player.y, anchor.x, anchor.y);
      if (curRoom !== activeCm.roomName || dAnchor > 170) {
        moveAlongPath(player, anchor.x, anchor.y, engine, dt, now, 0.96);
      }
      if (hasActiveScream) {
        player.statusText = '🤝 听到动静但选择留下守约等搭档';
        player.lastThought = `刚才听到${ai.heardSound.roomName}有动静，但我答应了留守等搭档，不能半路违约！`;
      } else {
        player.statusText = `🚪 守约在${activeCm.roomName}等搭档`;
      }
      return;
    }
  }

  // 1.5 Execute active fast tactical order if one is live
  if (executeTacticalOrder(player, engine, dt, now)) return;

  // 2. Duck Faction AI (Duck / Morphling / Demolitionist): ruthless hunting when ready; fake tasks/patrol on cooldown!
  if (isDuckRole(player.role)) {
    // Morphling multi-face memory is passively updated every tick in engine.updateMorphMemory().
    if (player.role === 'morphling') {
      // Demorph safety retreat: if disguise is about to expire (<= 3.8s) and non-Ducks can see us, slip out of sight!
      if (player.morph && player.morph.expiresAt - now <= 3800 && !isMorphSpotSafe(player, engine, now)) {
        const curRoom = getRoomAt(player.x, player.y).name;
        const hideRm =
          ROOMS.find((r) => r.name !== curRoom && r.id !== 'dining') || ROOMS.find((r) => r.name !== curRoom) || ROOMS[0];
        const hidePt = getRoomAnchor(hideRm.name);
        player.statusText = `🎭 变身将失效，溜向${hideRm.name}避开视线`;
        player.lastThought = '⚠️ 变身快到期了，绝不能当面现原形，赶紧甩开视线！';
        moveAlongPath(player, hidePt.x, hidePt.y, engine, dt, now, 1.06);
        return;
      }

      // Proactive stealth morph: once kill is ready (or <= 4.5s away) and ZERO non-Ducks are watching,
      // morph in an empty spot ahead of time so the Morphling walks into the next room already disguised!
      if (engine.canMorph(player, now)) {
        const lockLeft = (engine.isFinalDuel() ? 3 : OPENING_KILL_LOCK_SEC) - (now - engine.roamStartedAt) / 1000;
        const cdLeft = KILL_COOLDOWN_SEC - (now - player.lastKillAt) / 1000;
        const killReadySoon = Math.max(lockLeft, cdLeft) <= 4.5;
        if (killReadySoon && isMorphSpotSafe(player, engine, now)) {
          engine.activateMorph(player, now);
        }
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

      // Prefer killing someone OTHER than our disguised/sampled identity so the framed player stays alive to take the blame!
      const frameTargetId =
        player.role === 'morphling'
          ? (player.morph && now < player.morph.expiresAt ? player.morph.targetId : player.morphSample?.targetId) || null
          : null;
      const orderedPrey = frameTargetId
        ? [...visiblePrey].sort((a, b) => (a.id === frameTargetId ? 1 : 0) - (b.id === frameTargetId ? 1 : 0))
        : visiblePrey;

      // Find a strictly safe prey (zero witnesses, OR Morphling framing kill while wearing another living player's face!)
      let isolated = orderedPrey.find((other) => isSafeDuckKill(player, other, engine, now));

      // Smart locked-room ambush: if alone with 1 prey in a side room and a hallway witness can see in, slam the door first!
      if (!isolated && engine.canDoorLock?.(now)) {
        const myRoom = getRoomAt(player.x, player.y);
        if (myRoom.id !== 'dining' && myRoom.id !== 'garden') {
          const sameRoomPrey = orderedPrey.filter((o) => getRoomAt(o.x, o.y).id === myRoom.id);
          if (sameRoomPrey.length === 1 && dist2D(player.x, player.y, sameRoomPrey[0].x, sameRoomPrey[0].y) < 260) {
            engine.triggerDoorLock(player, now);
            isolated = isSafeDuckKill(player, sameRoomPrey[0], engine, now) ? sameRoomPrey[0] : null;
          }
        }
      }

      if (isolated) {
        // NEVER morph right in front of a living victim or witness — stealth morph happens only when unobserved!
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
        if (isWithinReach(player, isolated, KILL_RANGE - 6, engine.getClosedDoors(now))) {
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

      // Seeing grouped Geese? Alternate between Fire Crisis and Lights Out to split them up!
      if (visiblePrey.length >= 2 && !engine.lightsOut && !engine.fireCrisis && engine.canSabotage(now)) {
        const fireChance = engine.lastSabotageKind === 'fire' ? 0.25 : 0.75;
        if (Math.random() < fireChance) {
          engine.triggerFireCrisis(player, now);
          player.lastThought = '好人抱团太紧，先引发庄园失火危机逼他们兵分两路！';
        } else {
          engine.triggerLightsOut(player, now);
          player.lastThought = '好人抱团不敢当面动手，先拉停电制造落单机会！';
        }
      }

      // Search the last room we saw someone in; without a lead, pick another room to patrol (avoiding our fresh murder scene!).
      if (!ai.roamTarget || dist2D(player.x, player.y, ai.roamTarget.x, ai.roamTarget.y) < 65 || now > ai.roamUntil) {
        const currentRoom = getRoomAt(player.x, player.y).name;
        const avoidCrimeRoom = ai.avoidRoom && now < ai.avoidRoom.until ? ai.avoidRoom.roomName : '';
        const framedName = player.morph?.name || player.morphSample?.name;
        const mates = engine.players.filter(o => isDuckRole(o.role)).map(o => o.name);
        const sighting = ai.sightings?.findLast(s => now - s.at <= 15000 && s.room !== currentRoom &&
          s.room !== avoidCrimeRoom && s.name !== framedName && !mates.includes(s.name));
        const patrolRooms = ROOMS.filter(r => r.name !== currentRoom && r.name !== avoidCrimeRoom);
        const fallbackRooms = patrolRooms.length ? patrolRooms : ROOMS.filter(r => r.name !== currentRoom);
        const roomName = sighting?.room || fallbackRooms[Math.floor(Math.random() * fallbackRooms.length)].name;
        const anchor = getRoomAnchor(roomName);
        ai.roamTarget = { x: anchor.x, y: anchor.y, roomName };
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
      const freshPool = visibleOthers.filter(
        (o) => !ai.inspectedIds?.has(o.id) || (player.suspectScores.get(o.name) || 0) >= 25
      );
      const candidates = freshPool.length ? freshPool : visibleOthers;
      const sorted = [...candidates].sort(
        (a, b) => (player.suspectScores.get(b.name) || 0) - (player.suspectScores.get(a.name) || 0)
      );
      const top = sorted[0];
      const topScore = player.suspectScores.get(top.name) || 0;
      const actionOccurred = Boolean(visibleBody || ai.heardSound) || topScore >= 20;
      const waitSec = freshPool.length ? OPENING_KILL_LOCK_SEC + 10 : OPENING_KILL_LOCK_SEC + 22;
      const midRoundReady = now - engine.roamStartedAt >= waitSec * 1000;
      if (actionOccurred || midRoundReady) {
        player.statusText = `🔍 侦探贴近查验 ${top.name}`;
        if (isWithinReach(player, top, 122, engine.getClosedDoors(now))) {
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
          !(o.bomb && now >= o.bomb.armedAt) &&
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
        if (isWithinReach(player, isolated, KILL_RANGE - 6, engine.getClosedDoors(now))) {
          if (freeOthersCount > 2 && getKillWitnesses(player, isolated, engine, now).length > 0) {
            player.lastThought = '⚠️ 刚冒出目击者，立刻闭嘴假装路过！';
            return;
          }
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
        if (isWithinReach(player, target, KILL_RANGE - 8, engine.getClosedDoors(now))) {
          engine.tryKill(player, target, now);
          return;
        }
        moveAlongPath(player, target.x, target.y, engine, dt, now, 1.05);
        return;
      }
    }
  }

  // 3.5 Heard nearby kill sound? Loyal promise-keepers hold their post for active door/escort promises; others rush to investigate!
  if (ai.heardSound && ROLES[player.role].faction === 'goose') {
    if (now >= ai.heardSound.expiresAt || dist2D(player.x, player.y, ai.heardSound.x, ai.heardSound.y) < 95) {
      ai.heardSound = null;
    } else if (getPersonaTraits(player).loyal && engine.hasActiveKeeperCommitment?.(player.id)) {
      player.statusText = '🤝 听到动静但选择留下守约等搭档';
      player.lastThought = `刚才听到${ai.heardSound.roomName}有动静，但我答应了留守等搭档，不能半路违约！`;
      return;
    } else {
      player.statusText = `🔊 听见惨叫，赶往${ai.heardSound.roomName}查看`;
      moveAlongPath(player, ai.heardSound.x, ai.heardSound.y, engine, dt, now, 1.02);
      return;
    }
  }

  // 3.8 Fire Crisis active? Good geese split across West/East unfixed valves immediately!
  if (engine.fireCrisis && ROLES[player.role].faction === 'goose') {
    const openValves = CRISIS_VALVES.filter((v) => !engine.fireCrisis.valves?.[v.id]?.fixed);
    if (openValves.length) {
      // Split across both open valves by seed parity so the whole team doesn't clump on one valve!
      const chosenValve =
        openValves.length >= 2
          ? openValves[ai.seed % openValves.length]
          : openValves[0];
      player.statusText = `🔥 紧急救火：赶往${chosenValve.roomName}`;
      if (dist2D(player.x, player.y, chosenValve.x, chosenValve.y) <= chosenValve.radius) {
        engine.progressCrisisValve(player, chosenValve.id, dt, now);
        return;
      }
      moveAlongPath(player, chosenValve.x, chosenValve.y, engine, dt, now, 1.06);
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
      const dToTarget = dist2D(player.x, player.y, target.x, target.y);
      if (dToTarget > 105) ai.isFollowingStep = true;
      else if (dToTarget <= 76) ai.isFollowingStep = false;
      if (ai.isFollowingStep) {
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
