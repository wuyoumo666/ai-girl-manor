import { CCTV_CAMERAS, getRoomAt, ROOMS, TASKS, VENTS } from '../shared/manorMap.js';
import {
  isDuckRole,
  LIGHTS_VISION_RADIUS,
  NORMAL_VISION_RADIUS,
  PLAYER_SPEED,
  ROLES
} from '../shared/protocol.js';
import { canPlayerSeePoint, dist2D, isSegmentClear } from './physics.js';

export const ROOM_ALIASES = {
  星空观象台: ['星空观象台', '观象台'],
  古典图书馆: ['古典图书馆', '图书馆'],
  庄园厨房: ['庄园厨房', '厨房'],
  玻璃花房: ['玻璃花房', '花房'],
  肖像画廊: ['肖像画廊', '画廊'],
  红毯宴会厅: ['红毯宴会厅', '宴会厅'],
  雪茄会客厅: ['雪茄会客厅', '会客厅'],
  古堡礼拜堂: ['古堡礼拜堂', '礼拜堂'],
  壁炉书房: ['壁炉书房', '书房'],
  月光后花园: ['月光后花园', '后花园', '花园'],
  幽暗地窖: ['幽暗地窖', '地窖'],
  配电室: ['配电室', '电房']
};

export const ROOM_NEIGHBORS = {
  星空观象台: ['肖像画廊'],
  古典图书馆: ['肖像画廊', '红毯宴会厅', '庄园厨房'],
  庄园厨房: ['古典图书馆', '雪茄会客厅', '玻璃花房'],
  玻璃花房: ['庄园厨房', '雪茄会客厅', '古堡礼拜堂'],
  肖像画廊: ['星空观象台', '古典图书馆', '红毯宴会厅', '壁炉书房', '月光后花园'],
  红毯宴会厅: ['古典图书馆', '肖像画廊', '雪茄会客厅', '月光后花园', '幽暗地窖'],
  雪茄会客厅: ['庄园厨房', '红毯宴会厅', '玻璃花房', '幽暗地窖'],
  古堡礼拜堂: ['玻璃花房', '配电室'],
  壁炉书房: ['肖像画廊', '月光后花园'],
  月光后花园: ['肖像画廊', '壁炉书房', '红毯宴会厅', '幽暗地窖'],
  幽暗地窖: ['红毯宴会厅', '雪茄会客厅', '月光后花园', '配电室'],
  配电室: ['古堡礼拜堂', '幽暗地窖']
};

/**
 * Generates a private role playbook at the start of every roam round:
 * - Duck: pre-plans a coherent fake alibi route so it doesn't stutter at Round Table.
 * - Sheriff: stays stealthy early until holding hard proof or endgame.
 * - Dodo: chooses a subtle bait room to claim/linger around (no cheesy giveaways!).
 */
export function initRoundPlaybook(player, engine) {
  const ai = player.ai;
  if (!ai.roundMemory) ai.roundMemory = [];
  if (!ai.sightings) ai.sightings = [];

  if (isDuckRole(player.role)) {
    const startRoom = '红毯宴会厅';
    const hop1List = ROOM_NEIGHBORS[startRoom];
    const hop1 = hop1List[Math.floor(Math.random() * hop1List.length)];
    const hop2List = (ROOM_NEIGHBORS[hop1] || []).filter((r) => r !== startRoom);
    const hop2 = hop2List[Math.floor(Math.random() * hop2List.length)] || '月光后花园';
    const extra =
      player.role === 'morphling'
        ? '（有机会再变身成他人外观嫁祸）'
        : player.role === 'demolitionist'
          ? '（偷偷装炸弹制造混乱）'
          : '';
    ai.playbook = {
      type: 'duck_alibi',
      fakeRoute: [startRoom, hop1, hop2],
      summary: `编造清白路线：${startRoom}→${hop1}→${hop2}${extra}`
    };
    return;
  }

  if (player.role === 'pelican') {
    ai.playbook = {
      type: 'pelican_hunt',
      summary: '中立鹈鹕：专找落单者整只吞进肚子，避开警长和坏鸭活到吞光全场独赢'
    };
    return;
  }

  if (player.role === 'detective') {
    ai.playbook = {
      type: 'detective_inspect',
      summary: '侦探：用查验技能锁定本轮带血凶手，圆桌精准报查杀'
    };
    return;
  }

  if (player.role === 'sheriff') {
    const aliveCnt = engine.players.filter((p) => p.alive).length;
    const reveal = aliveCnt <= 4;
    ai.playbook = {
      type: 'sheriff_stealth',
      revealBadge: reveal,
      summary: reveal ? '残局明跳警长带队' : '前期隐藏警长防首刀，握铁证再出手'
    };
    return;
  }

  if (player.role === 'dodo') {
    const baitRooms = ['庄园厨房', '幽暗地窖', '古典图书馆', '配电室'];
    const baitRoom = baitRooms[Math.floor(Math.random() * baitRooms.length)];
    ai.playbook = {
      type: 'dodo_subtle_bait',
      baitRoom,
      summary: `高级钓鱼剧本：故意在${baitRoom}附近晃悠并报轻微矛盾路线骗票`
    };
    return;
  }

  ai.playbook = {
    type: 'goose_detective',
    summary: '记清每人走过的房间与动向，听声找尸体并在圆桌抓路线矛盾'
  };
}

/**
 * Persists full cross-round Round-Table memory after EVERY meeting (including ties & skips!):
 * 1. Saves a compact public meeting summary (accusations, hard claims, vote breakdown, outcome)
 *    into `engine.meetingHistory` so NO AI ever forgets what happened in Round 1/2!
 * 2. Carries forward unresolved hard accusations (e.g., "Gemini saw X vent" on a tie vote).
 * 3. Flags defenders of ejected Ducks & pushers of ejected Geese.
 */
export function recordRoundMemory(engine, ejectResult) {
  if (!engine.meeting) return;
  if (!engine.meetingHistory) engine.meetingHistory = [];

  const m = engine.meeting;
  const round = m.round || engine.meetingHistory.length + 1;
  const allNames = engine.players.map((p) => p.name);
  const transcript = m.transcript || [];

  const hardAccusations = []; // { accuser, target, text }
  const highlights = [];

  for (const t of transcript) {
    const isHardClaim = /亲眼|密道|管道|当面|假做任务|铁狼|抓到撒谎|警长|自爆|血手印|吞/.test(t.text);
    const isVotePush = /坏鸭|凶手|投|出|踩|保/.test(t.text);
    if (isHardClaim || isVotePush) {
      highlights.push(`${t.speakerName}:「${t.text.slice(0, 38)}」`);
    }
    if (isHardClaim) {
      const voter = engine.players.find((p) => p.name === t.speakerName);
      const votedTargetId = voter ? m.votes?.get(voter.id) : null;
      const votedTargetName =
        votedTargetId && votedTargetId !== 'skip'
          ? engine.players.find((p) => p.id === votedTargetId)?.name || null
          : null;

      for (const name of allNames) {
        if (name === t.speakerName || !t.text.includes(name)) continue;
        // Cross-check with cast vote: if speaker explicitly voted for someone ELSE, they were NOT hard-accusing `name`!
        if (votedTargetName && votedTargetName !== name) continue;
        // Exclude co-witness / agreement / vouch mentions like "8号说的我作证", "跟8号投1号", "8号在场能作证", "8号清白"
        const isCoWitnessOrVouch = new RegExp(
          `(?:跟|同|信|保)${name}|${name}(?:说的|作证|能作证|都在场|在场|清白|可信|能证明)`
        ).test(t.text);
        const isDirectedAccuse =
          new RegExp(`(?:投|出|踩|挂|指认|看见|抓到|验出|查出|怀疑|锁定)${name}`).test(t.text) ||
          new RegExp(`${name}[^，。！？]{0,12}(?:钻|刀|杀|密道|管道|铁狼|坏鸭|凶手|血手印|撒谎|隐瞒|吞|自爆)`).test(t.text);
        if (isDirectedAccuse && !isCoWitnessOrVouch) {
          hardAccusations.push({ accuser: t.speakerName, target: name, text: t.text.slice(0, 38) });
        }
      }
    }
  }

  // Compact anonymous tally: e.g. "3号(4票) | 弃票(2票)"
  const voteSummary = (ejectResult?.voteTotals || [])
    .map((vt) => `${vt.targetName}(${vt.count}票)`)
    .join(' | ');

  const caseInfo =
    m.reason === 'body'
      ? `${m.reporterName}在${m.location}报${m.victimName}尸体`
      : `${m.reporterName}拍紧急铃`;
  const outcome = ejectResult?.ejected
    ? ejectResult.roleId && ejectResult.roleId !== 'unknown'
      ? `放逐了${ejectResult.victimName}(真身:${ejectResult.roleName})`
      : `放逐了${ejectResult.victimName}(身份未公布)`
    : ejectResult?.title || '无人出局';

  engine.meetingHistory.push({
    round,
    caseInfo,
    highlights: highlights.slice(0, 6),
    hardAccusations,
    voteSummary: voteSummary || '无投票',
    outcome
  });
  if (engine.meetingHistory.length > 4) engine.meetingHistory.shift();

  // Persist unresolved hard accusations across ties/skips so everyone remembers Round 1 proofs!
  for (const acc of hardAccusations) {
    if (ejectResult?.ejected && ejectResult.victimName === acc.target) continue;
    for (const p of engine.players) {
      if (!p.alive || isDuckRole(p.role) || p.name === acc.target) continue;
      if (!p.ai.roundMemory) p.ai.roundMemory = [];
      const note = `第${round}轮 ${acc.accuser} 铁证指认 ${acc.target}（${acc.text}），上轮未出局，本轮必须追查！`;
      if (!p.ai.roundMemory.includes(note)) p.ai.roundMemory.push(note);
      if (p.name !== acc.accuser) {
        p.suspectScores.set(acc.target, (p.suspectScores.get(acc.target) || 0) + 32);
      }
    }
  }

  // Ejection-specific social deduction: ONLY public voting/advocacy stances (never leak hidden role of ejected player!)
  if (ejectResult?.ejected) {
    const victimName = ejectResult.victimName;
    const revealedRole = ejectResult.roleId && ejectResult.roleId !== 'unknown' ? ejectResult.roleId : null;
    const wasDuck = revealedRole ? isDuckRole(revealedRole) : false;
    const wasGoose = revealedRole ? ROLES[revealedRole]?.faction === 'goose' : false;

    const accusers = new Set();
    const defenders = new Set();
    for (const t of transcript) {
      if (!t.text.includes(victimName)) continue;
      if (/坏鸭|凶手|投|出|踩|假做任务|密道|管道/.test(t.text)) accusers.add(t.speakerName);
      if (/好人|偏保|做任务|别投|保/.test(t.text)) defenders.add(t.speakerName);
    }

    for (const p of engine.players) {
      if (!p.alive) continue;
      if (!p.ai.roundMemory) p.ai.roundMemory = [];

      if (wasDuck) {
        for (const def of defenders) {
          if (def === p.name || def === victimName) continue;
          p.ai.roundMemory.push(`第${round}轮 ${def} 曾替真坏鸭 ${victimName} 说话/偏保(疑似同伙)`);
          p.suspectScores.set(def, (p.suspectScores.get(def) || 0) + 32);
        }
        for (const acc of accusers) {
          if (acc === p.name || acc === victimName) continue;
          p.ai.roundMemory.push(`第${round}轮 ${acc} 带队投出真坏鸭 ${victimName}(偏可信)`);
          p.suspectScores.set(acc, (p.suspectScores.get(acc) || 0) - 20);
        }
      } else if (wasGoose) {
        for (const acc of accusers) {
          if (acc === p.name || acc === victimName) continue;
          p.ai.roundMemory.push(`第${round}轮 ${acc} 带节奏投错好人 ${victimName}(需重点怀疑)`);
          p.suspectScores.set(acc, (p.suspectScores.get(acc) || 0) + 28);
        }
      } else {
        // Hidden-identity ejection: record purely public facts (who pushed / who defended) with zero role leak!
        const pushers = [...accusers].filter((n) => n !== p.name && n !== victimName).slice(0, 3);
        const backers = [...defenders].filter((n) => n !== p.name && n !== victimName).slice(0, 2);
        if (pushers.length) {
          p.ai.roundMemory.push(`第${round}轮 ${pushers.join('、')} 主推放逐了 ${victimName}（身份未公布，若后续仍死人说明凶手仍在场）`);
        }
        if (backers.length) {
          p.ai.roundMemory.push(`第${round}轮 ${backers.join('、')} 曾替被放逐的 ${victimName} 说话`);
        }
      }
    }
  }

  for (const p of engine.players) {
    if (p.ai?.roundMemory?.length > 8) {
      p.ai.roundMemory = p.ai.roundMemory.slice(-8);
    }
  }
}

/**
 * Formats prior-round meeting history + detects "silenced accuser" (someone accused X in Round N,
 * and got murdered right after in Round N+1!).
 */
export function buildPriorRoundsSummary(player, engine, aliveOthers) {
  const history = engine.meetingHistory || [];
  if (!history.length) return { summaryText: '', silencedAlerts: [] };

  const silencedAlerts = [];
  const victimName = engine.meeting?.reason === 'body' ? engine.meeting.victimName : '';
  const blocks = history.slice(-3).map((h) => {
    for (const acc of h.hardAccusations || []) {
      if (victimName && acc.accuser === victimName && aliveOthers.includes(acc.target)) {
        silencedAlerts.push({
          accuser: acc.accuser,
          target: acc.target,
          text: `⚠️【疑似灭口！】第${h.round}轮 ${acc.accuser} 刚铁证指认过 ${acc.target}，结果这轮 ${acc.accuser} 直接遇害！${acc.target} 嫌疑拉满！`
        });
      }
    }
    const lines = [
      `[第${h.round}轮] ${h.caseInfo} → 结果:${h.outcome} | 票型:${h.voteSummary}`,
      h.highlights.length ? `  关键发言: ${h.highlights.join(' / ')}` : ''
    ].filter(Boolean);
    return lines.join('\n');
  });

  return { summaryText: blocks.join('\n'), silencedAlerts };
}

/**
 * Strict eyewitness safety check before a Duck strikes:
 * Checks EVERY living non-Duck witness across FULL vision radius (+ safety margin for walking in)
 * on BOTH killer and victim positions, plus active CCTV cameras.
 */
export function getKillWitnesses(killer, target, engine, now = Date.now(), margin = 65) {
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const baseRadius = engine.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;
  const checkRadius = baseRadius + (engine.lightsOut ? 40 : margin);
  const witnesses = [];

  for (const w of engine.players) {
    if (!w.alive || w.swallowedBy || w.id === killer.id || w.id === target.id) continue;
    if (isDuckRole(killer.role) && isDuckRole(w.role)) continue;

    const seeTarget =
      dist2D(w.x, w.y, target.x, target.y) <= checkRadius &&
      isSegmentClear(w.x, w.y, target.x, target.y, 0, false, closedDoors);
    const seeKiller =
      dist2D(w.x, w.y, killer.x, killer.y) <= checkRadius &&
      isSegmentClear(w.x, w.y, killer.x, killer.y, 0, false, closedDoors);

    let seeViaCam = false;
    if (!engine.lightsOut && w.watchingCamIndex >= 0) {
      const cam = CCTV_CAMERAS[w.watchingCamIndex];
      if (
        cam &&
        ((dist2D(cam.x, cam.y, target.x, target.y) <= cam.radius &&
          isSegmentClear(cam.x, cam.y, target.x, target.y, 0, false, closedDoors)) ||
          (dist2D(cam.x, cam.y, killer.x, killer.y) <= cam.radius &&
            isSegmentClear(cam.x, cam.y, killer.x, killer.y, 0, false, closedDoors)))
      ) {
        seeViaCam = true;
      }
    }

    if (seeTarget || seeKiller || seeViaCam) {
      witnesses.push(w);
    }
  }
  return witnesses;
}

/**
 * Returns true ONLY if this kill wins the game outright OR has zero witnesses in sight/margin.
 */
export function isSafeDuckKill(killer, target, engine, now = Date.now()) {
  if (!isDuckRole(killer.role)) return true;
  const aliveDucks = engine.players.filter((p) => p.alive && !p.swallowedBy && isDuckRole(p.role)).length;
  const remainingOthers = engine.players.filter(
    (p) => p.alive && !p.swallowedBy && !isDuckRole(p.role) && p.id !== target.id
  );
  const combatCounterAlive = remainingOthers.some((p) => p.role === 'sheriff' || p.role === 'pelican');
  const winsImmediately =
    aliveDucks > remainingOthers.length ||
    (aliveDucks >= remainingOthers.length && !(aliveDucks === remainingOthers.length && combatCounterAlive));
  if (winsImmediately) return true;

  return getKillWitnesses(killer, target, engine, now, 70).length === 0;
}

/**
 * Strict eyewitness safety check before a Duck uses a vent:
 * Checks EVERY living free non-Duck witness across FULL vision radius (+ safety margin + CCTV)
 * at BOTH the entry vent AND the exit vent so Ducks NEVER jump into/out of a vent in front of witnesses!
 */
export function isSafeDuckVent(player, vent, engine, now = Date.now()) {
  if (!isDuckRole(player.role) || !vent) return false;
  const dest = VENTS.find((v) => v.id === vent.to);
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const baseRadius = engine.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;
  const entryRadius = baseRadius + (engine.lightsOut ? 45 : 70);
  const exitRadius = baseRadius + (engine.lightsOut ? 25 : 40);

  for (const w of engine.players) {
    if (!w.alive || w.swallowedBy || w.id === player.id || isDuckRole(w.role)) continue;
    const seeEntry =
      (dist2D(w.x, w.y, vent.x, vent.y) <= entryRadius &&
        isSegmentClear(w.x, w.y, vent.x, vent.y, 0, false, closedDoors)) ||
      (dist2D(w.x, w.y, player.x, player.y) <= entryRadius &&
        isSegmentClear(w.x, w.y, player.x, player.y, 0, false, closedDoors));
    if (seeEntry) return false;

    if (dest) {
      const seeExit =
        dist2D(w.x, w.y, dest.x, dest.y) <= exitRadius &&
        isSegmentClear(w.x, w.y, dest.x, dest.y, 0, false, closedDoors);
      if (seeExit) return false;
    }

    if (!engine.lightsOut && w.watchingCamIndex >= 0) {
      const cam = CCTV_CAMERAS[w.watchingCamIndex];
      if (
        cam &&
        ((dist2D(cam.x, cam.y, vent.x, vent.y) <= cam.radius &&
          isSegmentClear(cam.x, cam.y, vent.x, vent.y, 0, false, closedDoors)) ||
          (dest &&
            dist2D(cam.x, cam.y, dest.x, dest.y) <= cam.radius &&
            isSegmentClear(cam.x, cam.y, dest.x, dest.y, 0, false, closedDoors)))
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Translates raw coordinates into high-level semantic tactical intelligence
 * so LLMs immediately grasp isolation, witnesses, escape vents, and threats.
 */
export function buildSpatialRadar(player, engine, now) {
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const myRoom = getRoomAt(player.x, player.y);
  const neighbors = ROOM_NEIGHBORS[myRoom.name] || [];

  const visibleOthers = engine.players.filter(
    (o) =>
      o.alive &&
      !o.swallowedBy &&
      o.id !== player.id &&
      canPlayerSeePoint(player, o.x, o.y, engine.lightsOut, closedDoors)
  );

  const nonDuckVisible = visibleOthers.filter((o) => !isDuckRole(o.role));
  const isolatedPrey = nonDuckVisible.find((other) => isSafeDuckKill(player, other, engine, now));

  // Nearest vent & escape time for Ducks
  const nearestVent = VENTS.reduce((best, v) =>
    dist2D(player.x, player.y, v.x, v.y) < dist2D(player.x, player.y, best.x, best.y) ? v : best
  );
  const ventDist = dist2D(player.x, player.y, nearestVent.x, nearestVent.y);
  const ventSec = Number((ventDist / PLAYER_SPEED).toFixed(1));
  const ventDest = VENTS.find((v) => v.id === nearestVent.to);
  const ventSafe = isDuckRole(player.role) ? isSafeDuckVent(player, nearestVent, engine, now) : false;

  const pendingTasks = player.tasks
    .filter((id) => !player.completedTasks.has(id))
    .map((id) => TASKS.find((t) => t.id === id))
    .filter(Boolean);

  const aliveOthers = engine.players.filter((o) => o.alive && o.id !== player.id);
  const highSuspects = aliveOthers
    .filter((o) => (player.suspectScores.get(o.name) || 0) >= 35)
    .sort((a, b) => (player.suspectScores.get(b.name) || 0) - (player.suspectScores.get(a.name) || 0));
  const trustedPlayers = aliveOthers.filter((o) => (player.suspectScores.get(o.name) || 0) <= -18);

  return {
    myRoom,
    neighbors,
    visibleOthers,
    nonDuckVisible,
    isolatedPrey: isolatedPrey || null,
    nearestVent,
    ventSec,
    ventSafe,
    ventDestRoom: ventDest ? ventDest.roomName : '',
    pendingTasks,
    highSuspects,
    trustedPlayers,
    killReady: engine.canPlayerKill(player, now),
    canSabotage: engine.canSabotage(now),
    canDoorLock: engine.canDoorLock ? engine.canDoorLock(now) : false,
    lightsOut: engine.lightsOut,
    inSideRoom: myRoom.id !== 'dining' && myRoom.id !== 'garden'
  };
}

/**
 * Automatic Round-Table Lie & Contradiction Detector:
 * Compares what every speaker claims in transcript against this AI's own timestamped sightings!
 */
export function detectTranscriptContradictions(player, engine, now = Date.now()) {
  const contradictions = [];
  const sightings = player.ai.sightings || [];
  const transcript = engine.meeting?.transcript || [];

  for (const entry of transcript) {
    if (entry.speakerId === player.id) continue;
    // Match BOTH full names AND short names (e.g. "宴会厅", "厨房", "地窖", "图书馆", "花园", "书房")!
    const claimedRooms = ROOMS.map((r) => r.name).filter((rn) =>
      (ROOM_ALIASES[rn] || [rn]).some((alias) => entry.text.includes(alias))
    );
    if (!claimedRooms.length) continue;

    // Look for this AI's most recent sighting of the speaker within this round
    const recentSighting = [...sightings]
      .reverse()
      .find((s) => s.name === entry.speakerName && now - s.at <= 120000);
    if (!recentSighting) continue;

    // Contradiction ONLY if speaker omitted the room where we saw them (using all aliases!)
    const claimedSeenRoom = claimedRooms.includes(recentSighting.room);
    const adjacentToClaimed = claimedRooms.some((cr) =>
      (ROOM_NEIGHBORS[cr] || []).includes(recentSighting.room)
    );
    const strongClaim = /一直|全程|只在|从没去/.test(entry.text);

    if (!claimedSeenRoom && (strongClaim || !adjacentToClaimed)) {
      const sec = Math.max(1, Math.round((now - recentSighting.at) / 1000));
      contradictions.push({
        targetName: entry.speakerName,
        claimedRooms,
        seenRoom: recentSighting.room,
        sec,
        text: strongClaim
          ? `${entry.speakerName}刚才说只去了${claimedRooms.join('和')}，但我明明在${recentSighting.room}见过${entry.speakerName}`
          : `${entry.speakerName}刚才报路线提了${claimedRooms.join('和')}却漏掉了${recentSighting.room}，我明明在${recentSighting.room}见过${entry.speakerName}`
      });
    }
  }
  return contradictions;
}
