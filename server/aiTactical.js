import { CRISIS_VALVES, ROOMS } from '../shared/manorMap.js';
import { isDuckRole, OPENING_KILL_LOCK_SEC, ROLES, TACTICAL_LLM_TIMEOUT_MS } from '../shared/protocol.js';
import { buildSpatialRadar, getKillWitnesses, getPersonaTraits, isMorphSpotSafe } from './aiMemory.js';
import { fastSingleCompletion, hasValidLlmConfig } from './fastLlm.js';
import { canPlayerSeeBody, dist2D } from './physics.js';

export function buildTacticalSystemPrompt(player) {
  const role = player?.role || 'goose';
  let discipline =
    '- 好人纪律：握铁证优先拍铃，停电优先修电闸，远离高疑对象，优先清任务或与可信队友抱团。';
  if (isDuckRole(role)) {
    discipline =
      '- 坏鸭纪律：绝不在有目击者时当面刀人或当面变身（残局一刀直接赢或正顶脸嫁祸除外）；人多先拉停电、装做任务或转移找落单。';
  } else if (role === 'pelican') {
    discipline =
      '- 鹈鹕纪律：绝不当众吞人！只在目标落单无目击或残局必胜时吞噬，肚里有活口后避开警长伺机拍铃消化。';
  } else if (role === 'dodo') {
    discipline =
      '- 呆呆鸟纪律：故意尾随、在案发区附近鬼祟晃悠吸引怀疑诱票，同时避开真刀。';
  } else if (role === 'sheriff') {
    discipline =
      '- 警长纪律：误杀好人会双死！无亲眼铁证（当面刀/吞人/钻密道/当面变身）切忌盲刀；亲眼见鹈鹕吞人则立刻刀鹈鹕救人，别拍铃。';
  } else if (role === 'birdwatcher') {
    discipline =
      '- 观鸟者纪律：你能隔一堵墙或锁门偷窥隔壁房间（320px），善用墙体掩护偷窥抓刀人/钻密道，握铁证立刻拍铃。';
  }
  return `你是《AI娘庄园·推理对决》自主AI选手的战术大脑。系统已将合法行动整理成编号选项（1~5），若有教练耳麦密令最高优先级服从。
${discipline}
严格只回复一行：选项编号|8到18字简明战术理由
示例：1|厨房无目击，锁门单杀后钻密道洗白`;
}

const GLOBAL_MAX_INFLIGHT = 4;
let globalInflight = 0;

/**
 * Returns how `observer` currently perceives `target` (respecting Morphling disguise for non-Ducks).
 * Prompts, option text, and suspicion lookups MUST use `seen.name`/`seen.rawName`, never leaking `target.name`.
 */
function perceivedIdentity(observer, target, engine, now) {
  if (!target) {
    return { name: '', rawName: '', apparentId: null, realId: null, isSelfFace: false, disguised: false };
  }
  const knowsReal = observer.id === target.id || (isDuckRole(observer.role) && isDuckRole(target.role));
  if (knowsReal || !engine.getDisplayedIdentity) {
    return {
      name: target.name,
      rawName: target.name,
      apparentId: target.id,
      realId: target.id,
      isSelfFace: false,
      disguised: false
    };
  }
  const disp = engine.getDisplayedIdentity(target, now);
  if (!disp.morphed) {
    return {
      name: target.name,
      rawName: target.name,
      apparentId: target.id,
      realId: target.id,
      isSelfFace: false,
      disguised: false
    };
  }
  const isSelfFace = disp.name === observer.name;
  const apparent = isSelfFace ? null : engine.players.find((p) => p.name === disp.name) || null;
  return {
    name: isSelfFace ? `假${observer.name}` : disp.name,
    rawName: disp.name,
    apparentId: apparent ? apparent.id : target.id,
    realId: target.id,
    isSelfFace,
    disguised: true
  };
}

/**
 * Generates 3~5 strictly legal, risk-annotated tactical choices for the current AI state.
 * Guarantees 100% valid execution and cuts LLM response latency to ~0.4–0.9s!
 */
export function buildTacticalOptions(player, engine, radar, now) {
  const opts = [];
  const role = player.role;

  // --- DUCK FACTION OPTIONS (DUCK / MORPHLING / DEMOLITIONIST) ---
  if (isDuckRole(role)) {
    const isDemo = role === 'demolitionist';
    const rememberedFaces = role === 'morphling' ? (engine.getRememberedMorphTargets?.(player) || []) : [];
    if (role === 'morphling' && engine.canMorph?.(player, now) && rememberedFaces.length > 0) {
      const safeNow = isMorphSpotSafe(player, engine, now);
      const faceNames = rememberedFaces.map((f) => f.name).join('、');
      opts.push({
        action: 'morph',
        label: safeNow ? `🎭 躲角落变身(${faceNames})` : `🎭 先避开视线再变身(${faceNames})`,
        desc: safeNow
          ? `当前无人盯着，立刻变身伪装（已记样貌：${faceNames}，持续14秒），再去刀其他人嫁祸！`
          : `附近有人盯着绝不当面变身！先溜到无人角落再变身（已记样貌：${faceNames}）去嫁祸！`
      });
    } else if (role === 'morphling' && rememberedFaces.length === 0 && radar.nonDuckVisible.length > 0) {
      const sTgt = radar.nonDuckVisible[0];
      opts.push({
        action: 'morph',
        targetId: sTgt.id,
        targetName: sTgt.name,
        label: `🧠 靠近 ${sTgt.name} 记住样貌`,
        desc: `和 ${sTgt.name} 待在一起约 2.5 秒记住对方样貌，之后就能躲角落变身成 ${sTgt.name} 嫁祸！`
      });
    }
    if (radar.killReady && radar.isolatedPrey && !(isDemo && radar.isolatedPrey.bomb)) {
      const prey = radar.isolatedPrey;
      if (radar.inSideRoom && radar.canDoorLock) {
        opts.push({
          action: 'ambush_kill',
          targetId: prey.id,
          targetName: prey.name,
          label: isDemo ? `锁门给 ${prey.name} 埋定时炸弹` : `锁门单杀 ${prey.name}`,
          desc: isDemo
            ? `先锁死${radar.myRoom.name}门再偷偷给 ${prey.name} 装上12秒定时炸弹（随后钻密道去${radar.ventDestRoom}制造不在场证明）`
            : `先锁死${radar.myRoom.name}门再贴身斩杀 ${prey.name}（当前无目击，刀完约${radar.ventSec}秒钻密道逃往${radar.ventDestRoom}）`
        });
      }
      opts.push({
        action: 'strike',
        targetId: prey.id,
        targetName: prey.name,
        label: isDemo ? `给 ${prey.name} 埋12秒定时炸弹` : `直接斩杀 ${prey.name}`,
        desc: isDemo
          ? `悄悄给落单的 ${prey.name} 安放12秒定时炸弹（1.8秒后激活可传递，随后迅速远离）`
          : `立刻贴身斩杀落单的 ${prey.name}（无目击，随后钻密道脱身）`
      });
    }

    if (!radar.lightsOut && !engine.fireCrisis && radar.canSabotage && (radar.nonDuckVisible.length >= 2 || radar.killReady)) {
      opts.push({
        action: 'fire_crisis',
        label: '🔥 引发庄园失火危机',
        desc: '同时引燃双点失火危机（40秒倒计时），强迫好人兵分两路去书房和厨房关阀，超时直赢！'
      });
      opts.push({
        action: 'lights_out',
        label: '⚡ 拉停电制造混乱',
        desc: '立刻拉配电闸停电，大幅缩窄好人视野，趁黑混水摸鱼/偷袭'
      });
    }

    if (radar.pendingTasks.length) {
      const t = radar.pendingTasks[0];
      opts.push({
        action: 'do_task',
        label: `伪装做任务(${t.roomName})`,
        desc: `去${t.roomName}假装做「${t.label}」融入好人群体（总任务条每累计4个才跳一次，不会被看穿）`
      });
    }

    // ONLY offer vent when BOTH entry and exit vents are 100% witness-free (NEVER commit suicide venting in front of witnesses!)
    if (radar.ventSec <= 2.4 && radar.ventSafe) {
      opts.push({
        action: 'vent',
        label: `秘密钻密道去${radar.ventDestRoom}`,
        desc: `密道出入口均无目击者，可秘密钻密道瞬移到${radar.ventDestRoom}（距离仅${radar.ventSec}秒，迅速转移或造不在场证明）`
      });
    }

    // Add 1-2 smart adjacent/hunting rooms
    const huntRooms = radar.neighbors.length ? radar.neighbors : ['庄园厨房', '幽暗地窖'];
    for (const rn of huntRooms.slice(0, 2)) {
      if (opts.length >= 4) break;
      opts.push({
        action: 'goto',
        roomName: rn,
        label: `去${rn}搜寻猎物`,
        desc: `前往相邻房间【${rn}】巡查，寻找落单好人`
      });
    }

    // If kill is ready & prey visible, even with witnesses present, keep risky strike visible as last option for LLM's own judgment
    if (radar.killReady && !radar.isolatedPrey && radar.nonDuckVisible.length > 0 && opts.length < 5) {
      const prey = radar.nonDuckVisible[0];
      const wits = getKillWitnesses(player, prey, engine, now);
      opts.push({
        action: 'strike',
        targetId: prey.id,
        targetName: prey.name,
        label: isDemo ? `冒险给 ${prey.name} 埋炸弹` : `冒险强刀 ${prey.name}`,
        desc: isDemo
          ? `⚠️人多时给 ${prey.name} 埋炸弹（周围有${wits.map((w) => w.name).join('、')}，炸弹会在人群中击鼓传花制造大混乱）`
          : `⚠️高风险当面出刀 ${prey.name}（周围有${wits.map((w) => w.name).join('、')}在视野内，出刀大概率会被当场目击实锤，仅搏命时考虑）`
      });
    }
    return opts.slice(0, 5);
  }

  // --- PELICAN (SOLO NEUTRAL) OPTIONS ---
  if (role === 'pelican') {
    const freeOthersCount = engine.players.filter((o) => o.alive && !o.swallowedBy && o.id !== player.id).length;
    const safePrey = engine.canPelicanEat?.(player, now)
      ? radar.visibleOthers.find(
          (o) => freeOthersCount <= 2 || getKillWitnesses(player, o, engine, now).length === 0
        )
      : null;
    if (safePrey) {
      const seenPrey = perceivedIdentity(player, safePrey, engine, now);
      opts.push({
        action: 'pelican_eat',
        targetId: safePrey.id,
        targetName: seenPrey.name,
        label: `🦅 张嘴整只吞噬 ${seenPrey.name}`,
        desc: `眼前 ${seenPrey.name} 落单无目击！立刻整只吞进肚子里（不留尸体，活到开会直接消化，吞光全场单人独赢！）`
      });
    }
    if ((player.swallowedIds?.length || 0) > 0 && engine.canRingEmergencyBell?.(player, now)) {
      opts.push({
        action: 'call_bell',
        label: `🔔 拍铃直接消化肚中${player.swallowedIds.length}人`,
        desc: `你肚子里正装着${player.swallowedIds.length}名活人！立刻冲回宴会厅拍铃开会即可安全消化他们（防止中途被杀放人）`
      });
    }
    for (const rn of (radar.neighbors.length ? radar.neighbors : ['庄园厨房', '幽暗地窖']).slice(0, 3)) {
      opts.push({
        action: 'goto',
        roomName: rn,
        label: `去${rn}物色猎物`,
        desc: `前往【${rn}】寻找落单玩家，伺机吞噬`
      });
    }
    return opts.slice(0, 5);
  }

  // --- DODO OPTIONS ---
  if (role === 'dodo') {
    const baitTarget = radar.visibleOthers[0] || engine.players.find((p) => p.alive && p.id !== player.id);
    if (baitTarget) {
      const seenBait = radar.visibleOthers.includes(baitTarget)
        ? perceivedIdentity(player, baitTarget, engine, now)
        : { name: baitTarget.name };
      opts.push({
        action: 'follow',
        targetId: baitTarget.id,
        targetName: seenBait.name,
        label: `鬼祟尾随 ${seenBait.name}`,
        desc: `故意贴身跟踪 ${seenBait.name} 制造压迫感，骗好人在圆桌把你当坏鸭投出去独赢`
      });
    }
    const baitRoom = player.ai.playbook?.baitRoom || '庄园厨房';
    opts.push({
      action: 'goto',
      roomName: baitRoom,
      label: `蹲守${baitRoom}钓鱼`,
      desc: `去${baitRoom}附近鬼鬼祟祟晃悠，假装寻找落单目标骗票`
    });
    opts.push({
      action: 'goto',
      roomName: radar.neighbors[0] || '红毯宴会厅',
      label: `换去${radar.neighbors[0] || '红毯宴会厅'}晃悠`,
      desc: `切换房间逛街，避免真被坏鸭随手刀死`
    });
    return opts.slice(0, 4);
  }

  // --- GOOD GEESE (GOOSE / SHERIFF / DETECTIVE / CANADIAN) ---
  const aliveOtherNames = engine.players
    .filter((o) => o.alive && !o.swallowedBy && o.id !== player.id)
    .map((o) => o.name);
  const visEntries = radar.visibleOthers.map((o) => ({
    entity: o,
    seen: perceivedIdentity(player, o, engine, now)
  }));

  if (role === 'detective' && engine.canInspect?.(player, now) && visEntries.length > 0) {
    const freshVis = visEntries.filter(
      ({ seen }) =>
        seen.isSelfFace ||
        !player.ai?.inspectedIds?.has(seen.apparentId) ||
        (player.suspectScores.get(seen.rawName) || 0) >= 25
    );
    const pool = freshVis.length ? freshVis : visEntries;
    const topTarget = [...pool].sort(
      (a, b) =>
        (b.seen.isSelfFace ? 200 : player.suspectScores.get(b.seen.rawName) || 0) -
        (a.seen.isSelfFace ? 200 : player.suspectScores.get(a.seen.rawName) || 0)
    )[0];
    opts.push({
      action: 'inspect',
      targetId: topTarget.entity.id,
      targetName: topTarget.seen.name,
      label: `🔍 侦探查验 ${topTarget.seen.name}`,
      desc: `贴近查验 ${topTarget.seen.name} 本轮是否杀过人（有血手印即100%实锤凶手，每轮仅限查1人！）`
    });
  }

  let riskySheriffStrike = null;
  if (role === 'sheriff' && radar.killReady && visEntries.length > 0) {
    const provenName = player.getTopHardSuspect(aliveOtherNames, 95);
    const visibleSelfFake = visEntries.find(({ seen }) => seen.isSelfFace);
    const visibleProven =
      visibleSelfFake || (provenName ? visEntries.find(({ seen }) => seen.rawName === provenName) : null);
    if (visibleProven) {
      opts.push({
        action: 'strike',
        targetId: visibleProven.entity.id,
        targetName: visibleProven.seen.name,
        label: `警长拔刀斩杀 ${visibleProven.seen.name}`,
        desc: visibleProven.seen.isSelfFace
          ? `眼前这个 ${visibleProven.seen.name} 竟敢冒充你的样貌，100% 是变形鸭，正义出刀必中！`
          : `你亲眼掌握 ${visibleProven.seen.name} 行凶/钻密道铁证，正义出刀必中！`
      });
    } else {
      // Let the Sheriff AI decide for itself whether to gamble on a visible suspect (with honest double-kill risk warning!)
      const topVis = [...visEntries].sort(
        (a, b) => (player.suspectScores.get(b.seen.rawName) || 0) - (player.suspectScores.get(a.seen.rawName) || 0)
      )[0];
      const sc = player.suspectScores.get(topVis.seen.rawName) || 0;
      const isThreeEndgame = aliveOtherNames.length === 2;
      riskySheriffStrike = {
        action: 'strike',
        targetId: topVis.entity.id,
        targetName: topVis.seen.name,
        label: isThreeEndgame ? `⚔️ 3人残局决胜斩杀 ${topVis.seen.name}` : `警长赌刀 ${topVis.seen.name}`,
        desc: isThreeEndgame
          ? `【3人残局生死战！】场上只剩你和另外2人，其中必有最后1只狼/鹈鹕！若放任狼先手出刀好人直接判负；结合跨轮记忆判断 ${topVis.seen.name}(当前嫌疑分${sc}) 是真凶就果断先手拔刀（误杀好人会双死，没把握则选拍铃或拉开距离）`
          : `对眼前的 ${topVis.seen.name}(当前嫌疑分${sc}) 冒险出刀（⚠️未握100%铁证：刀中坏鸭/呆呆鸟立大功，若误杀好人则双方双死！按你的性格自行判断）`
      };
    }
  }

  if (player.ai.heardSound && now < player.ai.heardSound.expiresAt) {
    opts.push({
      action: 'investigate_sound',
      roomName: player.ai.heardSound.roomName,
      label: `循声排查${player.ai.heardSound.roomName}`,
      desc: `刚才听见${player.ai.heardSound.roomName}方向传来打斗惨叫声，立刻过去寻找尸体并报警！`
    });
  }

  if (engine.fireCrisis) {
    const openValves = CRISIS_VALVES.filter((v) => !engine.fireCrisis.valves?.[v.id]?.fixed);
    if (openValves.length) {
      const nearest = [...openValves].sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y))[0];
      opts.push({
        action: 'fix_crisis',
        roomName: nearest.roomName,
        label: `🔥 速去${nearest.roomName}关消防阀`,
        desc: `庄园失火危机倒计时！立刻赶往${nearest.roomName}关闭${nearest.label}，避免超时判负！`
      });
    }
  }

  if (radar.lightsOut) {
    opts.push({
      action: 'fix_power',
      label: '速去配电室修电闸',
      desc: '当前全场停电视野极小，立刻赶去右下角配电室恢复供电'
    });
  }

  const aliveHardSus = player.getTopHardSuspect(aliveOtherNames);
  if (aliveHardSus && engine.canRingEmergencyBell?.(player, now)) {
    opts.push({
      action: 'call_bell',
      label: '冲回圆桌拍铃报警',
      desc: `你已亲眼握有 ${aliveHardSus} 的铁证，立刻跑回红毯宴会厅拍铃开会投出他！`
    });
  }

  if (radar.pendingTasks.length) {
    const t = radar.pendingTasks[0];
    opts.push({
      action: 'do_task',
      label: `去做任务(${t.roomName})`,
      desc: `前往${t.roomName}完成「${t.label}」推进庄园总任务进度`
    });
  }

  const visibleSus =
    visEntries.find(({ seen }) => seen.isSelfFace) ||
    visEntries.find(({ seen }) => radar.highSuspects.some((s) => s.name === seen.rawName));
  if (visibleSus) {
    opts.push({
      action: 'avoid',
      targetId: visibleSus.entity.id,
      targetName: visibleSus.seen.name,
      label: `远离可疑的 ${visibleSus.seen.name}`,
      desc: `和嫌疑人 ${visibleSus.seen.name} 拉开安全距离，防止被单杀`
    });
  }

  const trustedNear = visEntries.find(({ entity, seen }) => {
    if (seen.isSelfFace) return false;
    if (!radar.trustedPlayers.some((t) => t.name === seen.rawName)) return false;
    const alreadyFollowingMe =
      entity?.ai?.tactical?.action === 'follow' &&
      entity.ai.tactical.targetId === player.id &&
      now < (entity.ai.tactical.expiresAt || 0);
    return !alreadyFollowingMe;
  });
  if (trustedNear) {
    opts.push({
      action: 'follow',
      targetId: trustedNear.entity.id,
      targetName: trustedNear.seen.name,
      label: `与可信的 ${trustedNear.seen.name} 抱团`,
      desc: `和验证过的好人 ${trustedNear.seen.name} 一起行动互相作证`
    });
  }

  for (const rn of radar.neighbors) {
    if (opts.length >= (riskySheriffStrike ? 4 : 5)) break;
    opts.push({
      action: 'goto',
      roomName: rn,
      label: `巡查${rn}`,
      desc: `前往相邻房间【${rn}】查看动向与是否有人遇害`
    });
  }
  // Put non-proven Sheriff gamble option at the end so LLMs freely choose it by personality while built-in fallback doesn't auto-suicide
  if (riskySheriffStrike) {
    opts.push(riskySheriffStrike);
  }
  void now;
  return opts.slice(0, 5);
}

function parseChoiceReply(raw, options) {
  const line = String(raw || '')
    .trim()
    .split(/\r?\n/)[0]
    .replace(/^["'`]+|["'`]+$/g, '');
  const parts = line.split(/[|｜:：]/);
  const numMatch = (parts[0] || line).match(/[1-9]/);
  const idx = numMatch ? Number(numMatch[0]) - 1 : 0;
  const chosen = options[idx] || options[0];
  const reason = (parts.slice(1).join(' ') || '')
    .trim()
    .replace(/^(?!\d+号)[0-9.\s]+/, '')
    .trim()
    .slice(0, 26);
  return { chosen, chosenIndex: options.indexOf(chosen) + 1, reason };
}

// Any skill keyword the role can't act on still gets a safe, visible response instead of silently doing nothing.
const SKILL_ORDER_RE = /刀|杀|斩|干掉|炸弹|埋弹|停电|拉闸|关灯|锁门|关门|变身|变形|嫁祸|查验|验|吞|拍铃|开会|报警|拉铃/;

function findMentionedPlayer(text, others) {
  return (
    others.find((o) => {
      if (text.includes(o.name)) return true;
      const num = o.name.replace(/号$/, '');
      return num !== o.name && new RegExp(`(?:^|[^0-9])${num}(?:号|[^0-9]|$)`).test(text);
    }) || null
  );
}

// Orb phrases say "落单的人" / "最可疑的人" instead of a name: resolve them against the live board.
function pickWhisperTarget(player, engine, text, pool, mentioned) {
  if (mentioned && pool.includes(mentioned)) return mentioned;
  if (!pool.length) return null;
  const byDist = (a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y);
  const sus = (o) => player.suspectScores.get(o.name) || 0;
  // A Sheriff swinging at a random loner is a coin-flip suicide, so it always goes for its top suspect.
  if (/可疑|嫌疑/.test(text) || player.role === 'sheriff') {
    return [...pool].sort((a, b) => sus(b) - sus(a) || byDist(a, b))[0];
  }
  if (/落单|单独|一个人/.test(text)) {
    const crowd = (o) =>
      engine.players.filter(
        (x) => x.alive && !x.swallowedBy && x.id !== player.id && x.id !== o.id && dist2D(x.x, x.y, o.x, o.y) <= 420
      ).length;
    return [...pool].sort((a, b) => crowd(a) - crowd(b) || byDist(a, b))[0];
  }
  return [...pool].sort(byDist)[0];
}

function whisperFallback(reason = '这条密令我的身份做不到，先专心做任务稳住') {
  return { action: 'do_task', label: '专心做任务', reason };
}

function interpretSkillOrder(player, engine, text, mentioned) {
  const role = player.role;
  const free = engine.players.filter((o) => o.alive && !o.swallowedBy && o.id !== player.id);
  const nonDucks = free.filter((o) => !isDuckRole(o.role));
  if (/停电|关灯|拉闸/.test(text) && isDuckRole(role)) {
    return { action: 'lights_out', label: '立刻拉闸停电', reason: '收到教练密令，马上关灯！' };
  }
  if (/关门|锁门/.test(text) && isDuckRole(role)) {
    return { action: 'door_lock', label: '关门锁死房间', reason: '收到教练密令，立刻关门！' };
  }
  if (/密道|钻管|快溜|快跑/.test(text) && isDuckRole(role)) {
    return { action: 'vent', label: '钻密道瞬移撤离', reason: '收到教练密令，钻密道脱身！' };
  }
  if (/变身|变形|伪装|采样|嫁祸/.test(text) && role === 'morphling') {
    const tgt = mentioned && nonDucks.includes(mentioned) ? mentioned : null;
    return {
      action: 'morph',
      targetId: tgt?.id || null,
      targetName: tgt?.name || '',
      label: tgt ? `采样变身 ${tgt.name}` : '立刻启动变身伪装',
      reason: '收到教练密令，立刻执行变身嫁祸！'
    };
  }
  if (/查验|验|检验|查血/.test(text) && role === 'detective') {
    if (player.inspectedThisRound) return whisperFallback('本轮已经验过人了，先专心做任务');
    const tgt = pickWhisperTarget(player, engine, text, free, mentioned);
    if (tgt) {
      return { action: 'inspect', targetId: tgt.id, targetName: tgt.name, label: `奉命查验 ${tgt.name}`, reason: `收到教练密令，立刻贴近查验 ${tgt.name} 是否带血！` };
    }
  }
  if (/吞|吃/.test(text) && role === 'pelican') {
    const tgt = pickWhisperTarget(player, engine, text, free, mentioned);
    if (tgt) {
      return { action: 'pelican_eat', targetId: tgt.id, targetName: tgt.name, label: `奉命吞噬 ${tgt.name}`, reason: `收到教练密令，立刻整只吞噬 ${tgt.name}！` };
    }
  }
  if (/放火|失火|毒雾|危机|火警/.test(text) && isDuckRole(role)) {
    return { action: 'fire_crisis', label: '引发庄园失火危机', reason: '收到教练密令，引爆双点失火危机拆散好人！' };
  }
  if (/救火|关阀|灭火|消防|危机|修/.test(text) && engine.fireCrisis) {
    const openValves = CRISIS_VALVES.filter((v) => !engine.fireCrisis.valves?.[v.id]?.fixed);
    const preferred =
      openValves.find((v) => text.includes(v.roomName) || text.includes(v.roomName.slice(-2))) ||
      [...openValves].sort((a, b) => dist2D(player.x, player.y, a.x, a.y) - dist2D(player.x, player.y, b.x, b.y))[0];
    if (preferred) {
      return { action: 'fix_crisis', roomName: preferred.roomName, label: `赶去${preferred.roomName}救火`, reason: `收到教练密令，速去${preferred.roomName}关阀救火！` };
    }
  }
  if (/修电|配电/.test(text) && engine.lightsOut) {
    return { action: 'fix_power', label: '赶去配电室修闸', reason: '收到教练密令，速修电闸！' };
  }
  if (/刀|杀|干掉|斩|出刀|炸弹|埋弹/.test(text) && ROLES[role].canKill) {
    const tgt = pickWhisperTarget(player, engine, text, isDuckRole(role) ? nonDucks : free, mentioned);
    if (tgt) {
      return {
        action: 'strike',
        targetId: tgt.id,
        targetName: tgt.name,
        label: role === 'demolitionist' ? `奉命埋弹 ${tgt.name}` : `奉命斩杀 ${tgt.name}`,
        reason: `收到教练密令，锁定目标 ${tgt.name}！`
      };
    }
  }
  return null;
}

export function interpretWhisperOrder(player, engine, whisperText) {
  const text = String(whisperText || '');
  const aliveOthers = engine.players.filter((o) => o.alive && o.id !== player.id);
  const mentioned = findMentionedPlayer(text, aliveOthers);
  const mentionedRoom = ROOMS.find((r) => text.includes(r.name) || text.includes(r.name.slice(-2)))?.name || '';

  if (/拍铃|报警|开会|拉铃/.test(text)) {
    if (engine.fireCrisis) {
      return { action: 'fix_crisis', label: '失火禁拍铃·先救火关阀', reason: '失火危机期间不能拍铃，先赶去关闭消防阀！' };
    }
    if (engine.lightsOut) {
      return { action: 'fix_power', label: '停电禁拍铃·先修电闸', reason: '停电期间不能拍铃，先冲配电室修闸！' };
    }
    if ((player.meetingsLeft ?? 1) > 0) {
      return { action: 'call_bell', label: '冲回圆桌拍铃', reason: '收到教练密令，立刻拍铃！' };
    }
  }
  if (/做任务|专心任务|去任务|干活/.test(text)) {
    return { action: 'do_task', label: '专心做任务', reason: '收到教练密令，埋头把任务做完！' };
  }
  const skill = interpretSkillOrder(player, engine, text, mentioned);
  if (skill) return skill;
  if (/远离|躲|小心|离.*远|(?:别|不要|不用|禁止)\s*(?:再|一直)?\s*(?:靠近|跟|贴)/.test(text) && mentioned) {
    return {
      action: 'avoid',
      targetId: mentioned.id,
      targetName: mentioned.name,
      label: `远离 ${mentioned.name}`,
      reason: `收到教练提醒，立刻远离 ${mentioned.name}！`
    };
  }
  if (/跟|抱团|贴|盯|保护/.test(text) && mentioned) {
    return {
      action: 'follow',
      targetId: mentioned.id,
      targetName: mentioned.name,
      label: `跟紧 ${mentioned.name}`,
      reason: `收到教练密令，立刻跟紧 ${mentioned.name}！`
    };
  }
  if (mentionedRoom) {
    return {
      action: 'goto',
      roomName: mentionedRoom,
      label: `前往${mentionedRoom}`,
      reason: `收到教练密令，赶往${mentionedRoom}！`
    };
  }
  if (SKILL_ORDER_RE.test(text)) return whisperFallback();
  return null;
}

const OPEN_WHISPER_NUANCE_RE = /怀疑|观察|留意|试探|看看|视情况|如果|是否|顺便|先看/;

const KNOWN_DIRECT_BUTTON_PHRASES = new Set([
  '专心做任务',
  '去拍铃开会',
  '去配电房修灯恢复供电',
  '现在拉闸停电',
  '锁门困住落单的人',
  '变形成别人去嫁祸',
  '去验最可疑的人',
  '找落单的人吞掉',
  '找机会刀落单的人',
  '给落单的人埋炸弹'
]);

function isDirectWhisperActionReady(player, engine, direct, whisperText, now) {
  if (!direct?.action) return false;
  const text = String(whisperText || '').trim();
  const isKnownButton = KNOWN_DIRECT_BUTTON_PHRASES.has(text);
  // Free-form tactical guidance with open judgment ("我怀疑3号，找机会观察") goes to the LLM.
  if (!isKnownButton && OPEN_WHISPER_NUANCE_RE.test(text)) return false;

  switch (direct.action) {
    case 'do_task':
      return (
        ROLES[player.role].faction === 'goose'
          ? (player.tasks || []).some((tId) => !player.completedTasks?.has(tId))
          : true
      );
    case 'call_bell':
      return !engine.lightsOut && Boolean(engine.canRingEmergencyBell?.(player, now));
    case 'fix_crisis':
      return Boolean(engine.fireCrisis);
    case 'fire_crisis':
      return isDuckRole(player.role) && Boolean(engine.canSabotage?.(now));
    case 'fix_power':
      return Boolean(engine.lightsOut);
    case 'lights_out':
      return isDuckRole(player.role) && Boolean(engine.canSabotage?.(now));
    case 'door_lock':
      return isDuckRole(player.role) && Boolean(engine.canDoorLock?.(now));
    case 'vent':
      return isDuckRole(player.role);
    case 'morph':
      return player.role === 'morphling' && Boolean(engine.canMorph?.(player, now));
    case 'inspect':
      return player.role === 'detective' && Boolean(engine.canInspect?.(player, now)) && Boolean(direct.targetId);
    case 'pelican_eat':
      return player.role === 'pelican' && Boolean(engine.canPelicanEat?.(player, now)) && Boolean(direct.targetId);
    case 'strike':
      return Boolean(ROLES[player.role].canKill && engine.canPlayerKill?.(player, now) && direct.targetId);
    case 'follow':
    case 'avoid':
      return Boolean(direct.targetId);
    case 'goto':
      return Boolean(direct.roomName);
    default:
      return false;
  }
}

function applyChosenOrder(
  player,
  chosen,
  reason,
  now,
  latencyMs,
  source,
  optionsCount,
  isWhisper = false,
  reqSeqOverride = null
) {
  const durationMs = isWhisper
    ? 14000
    : chosen.action === 'strike' || chosen.action === 'ambush_kill'
      ? 7200
      : chosen.action === 'do_task' || chosen.action === 'goto' || chosen.action === 'fix_power' || chosen.action === 'fix_crisis'
        ? 15000
        : 10000;
  const nextSeq = reqSeqOverride ?? ((player.ai.tactical?.reqSeq || 0) + 1);
  player.ai.tactical = {
    action: chosen.action,
    targetId: chosen.targetId || null,
    roomName: chosen.roomName || '',
    expiresAt: now + durationMs,
    busy: false,
    lastAskedAt: now,
    latencyMs,
    source,
    fromWhisper: isWhisper,
    reqSeq: nextSeq
  };
  player.ai.pauseUntil = 0;
  const tag = source === 'llm' ? `${(latencyMs / 1000).toFixed(1)}s` : '瞬算';
  const note = reason || chosen.label;
  player.lastDecision = {
    label: chosen.label,
    reason: note,
    optionsCount,
    latencyMs,
    source,
    at: now
  };
  player.lastThought = `🧠[${tag}·${chosen.label}] ${note}`;
  if (isWhisper && player.coachWhisper) {
    player.coachWhisper.ack = `🎧 已执行【${chosen.label}】：${note}`;
  }
}

export function detectTacticalTrigger(player, engine, now) {
  if (player.swallowedBy || (player.bomb && now >= player.bomb.armedAt)) return null;
  if (player.ai.fleeBombUntil && now < player.ai.fleeBombUntil) return null;
  const tac = player.ai.tactical;

  // 1. Absolute top priority: Coach per-round secret whisper PREEMPTS any in-flight patrol request!
  if (player.ai.pendingWhisper) {
    const whisper = player.ai.pendingWhisper;
    player.ai.pendingWhisper = null;
    return { kind: 'coach_whisper', whisper };
  }

  if (tac.busy) return null;

  const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
  const hasRealLlm = hasValidLlmConfig(cfg);
  const cooldownMs = hasRealLlm ? 11500 : 8000;
  if (now - tac.lastAskedAt < cooldownMs) return null;

  const radar = buildSpatialRadar(player, engine, now);

  // 2. Strategic crossroads: Duck faction sees SAFE isolated prey OR grouped prey with lights ready OR Morphling ready
  if (
    isDuckRole(player.role) &&
    ((radar.killReady && (radar.isolatedPrey || (radar.nonDuckVisible.length >= 2 && radar.canSabotage))) ||
      (player.role === 'morphling' && engine.canMorph?.(player, now) && radar.killReady))
  ) {
    return { kind: 'duck_crossroad', radar };
  }

  // 2.5 Pelican sees prey when swallow ready, or wants to digest belly
  if (
    player.role === 'pelican' &&
    ((engine.canPelicanEat?.(player, now) && radar.visibleOthers.length > 0) ||
      ((player.swallowedIds?.length || 0) > 0 && engine.canRingEmergencyBell?.(player, now)))
  ) {
    return { kind: 'pelican_crossroad', radar };
  }

  // 2.8 Detective sees someone while inspect is ready AND kills could have occurred (prefer uninspected players!)
  if (player.role === 'detective' && engine.canInspect?.(player, now) && radar.visibleOthers.length > 0) {
    const hasFresh = radar.visibleOthers.some((o) => {
      const seen = perceivedIdentity(player, o, engine, now);
      return (
        seen.isSelfFace ||
        !player.ai?.inspectedIds?.has(seen.apparentId) ||
        (player.suspectScores.get(seen.rawName) || 0) >= 25
      );
    });
    const waitSec = hasFresh ? OPENING_KILL_LOCK_SEC + 10 : OPENING_KILL_LOCK_SEC + 22;
    const closedDoors = engine.getClosedDoors(now);
    if (
      engine.bodies.some((body) => canPlayerSeeBody(player, body, engine.lightsOut, closedDoors)) ||
      Boolean(player.ai.heardSound) ||
      radar.highSuspects.length > 0 ||
      now - engine.roamStartedAt >= waitSec * 1000
    ) {
      return { kind: 'detective_inspect', radar };
    }
  }

  // 3. Sheriff sees a proven suspect, heavily suspected player, OR faces a 3-player endgame where 1 Wolf kill ends the match!
  if (player.role === 'sheriff' && radar.killReady && radar.visibleOthers.length > 0) {
    const aliveNames = engine.players.filter((o) => o.alive && !o.swallowedBy && o.id !== player.id).map((o) => o.name);
    const provenName = player.getTopHardSuspect(aliveNames, 95);
    const seenList = radar.visibleOthers.map((v) => perceivedIdentity(player, v, engine, now));
    const visSelfFake = seenList.some((seen) => seen.isSelfFace);
    const visProven = Boolean(provenName && seenList.some((seen) => seen.rawName === provenName));
    const traits = getPersonaTraits(player);
    const susThreshold = traits.cautious ? 72 : 55;
    const visHighSus = radar.highSuspects.find(
      (s) => s.score >= susThreshold && seenList.some((seen) => seen.rawName === s.name)
    );
    const isThreeEndgame = aliveNames.length === 2;
    if (visSelfFake || visProven || (hasRealLlm && (visHighSus || isThreeEndgame))) {
      return { kind: 'sheriff_crossroad', radar };
    }
  }

  // 4. Goose hears a nearby kill sound, holds hard evidence on an ALIVE suspect, or lights just went out
  if (ROLES[player.role].faction === 'goose') {
    const loyalKeepingPromise = Boolean(
      getPersonaTraits(player).loyal && engine.hasActiveKeeperCommitment?.(player.id)
    );
    if (loyalKeepingPromise) return null;
    if (player.ai.heardSound && now - player.ai.heardSound.at < 2000) {
      return { kind: 'heard_sound', radar };
    }
    const aliveNames = engine.players.filter((o) => o.alive && o.id !== player.id).map((o) => o.name);
    if (player.getTopHardSuspect(aliveNames) && engine.canRingEmergencyBell?.(player, now)) {
      return { kind: 'goose_alert', radar };
    }
    if (radar.lightsOut && now - engine.lastSabotageAt < 3500) return { kind: 'goose_alert', radar };
    if (engine.fireCrisis && now - engine.fireCrisis.startedAt < 3500) return { kind: 'goose_alert', radar };
  }

  // 5. Real LLM macro plan ONLY when idle / finished previous order (never yank AI mid-corridor!)
  const activelyWalkingOrder = Boolean(tac.action && now < tac.expiresAt);
  if (hasRealLlm && !activelyWalkingOrder && !player.doingTaskId) {
    return { kind: radar.visibleOthers.length ? 'room_encounter' : 'strategic_plan', radar };
  }

  return null;
}

export function triggerFastTacticalDecision(player, engine, trigger, now) {
  const radar = trigger.radar || buildSpatialRadar(player, engine, now);
  const isWhisper = trigger.kind === 'coach_whisper';
  const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;

  const options = buildTacticalOptions(player, engine, radar, now);
  let directWhisper = null;
  if (isWhisper) {
    const direct = interpretWhisperOrder(player, engine, trigger.whisper.text);
    if (direct) {
      directWhisper = direct;
      // The coach's order must be option #1 even when the menu already offered the same move further down.
      const dupIdx = options.findIndex(
        (o) => o.action === direct.action && o.targetId === direct.targetId && o.roomName === direct.roomName
      );
      if (dupIdx >= 0) options.splice(dupIdx, 1);
      options.unshift({
        ...direct,
        desc: `【教练密令直达】${direct.reason}`
      });
    }
  }
  if (!options.length) return;

  // Unambiguous executable coach button orders execute immediately without an extra LLM round-trip,
  // and supersede any still-in-flight routine patrol request via reqSeq.
  if (isWhisper && directWhisper && isDirectWhisperActionReady(player, engine, directWhisper, trigger.whisper.text, now)) {
    const best = options[0];
    applyChosenOrder(player, best, best.reason || best.label, now, 1, 'local', options.length, true);
    return;
  }

  // Built-in instant brain (or concurrency fallback): picks option #1 (already priority-ranked!)
  if (!hasValidLlmConfig(cfg) || (!isWhisper && globalInflight >= GLOBAL_MAX_INFLIGHT)) {
    if (trigger.kind === 'strategic_plan' || trigger.kind === 'room_encounter') return;
    const best = options[0];
    applyChosenOrder(player, best, best.reason || best.desc.slice(0, 22), now, 1, 'local', options.length, isWhisper);
    return;
  }

  const myReqSeq = (player.ai.tactical.reqSeq || 0) + 1;
  const startMatchSeq = engine.matchSeq || 0;
  const startRound = engine.roundNumber || 0;
  player.ai.tactical.reqSeq = myReqSeq;
  player.ai.tactical.busy = true;
  player.ai.tactical.lastAskedAt = now;
  globalInflight++;

  const isStale = () => {
    const t = Date.now();
    return (
      engine.phase !== 'roam' ||
      !player.alive ||
      Boolean(player.swallowedBy) ||
      Boolean(player.bomb && t >= player.bomb.armedAt) ||
      Boolean(player.ai?.fleeBombUntil && t < player.ai.fleeBombUntil) ||
      (engine.matchSeq || 0) !== startMatchSeq ||
      (engine.roundNumber || 0) !== startRound ||
      (player.ai?.tactical?.reqSeq || 0) !== myReqSeq
    );
  };

  const visibleSummary = radar.visibleOthers.length
    ? radar.visibleOthers
        .map((o) => {
          const seen = perceivedIdentity(player, o, engine, now);
          const d = Math.round(dist2D(player.x, player.y, o.x, o.y));
          const sc = seen.isSelfFace ? 100 : player.suspectScores.get(seen.rawName) || 0;
          const tag = seen.isSelfFace ? '冒充我的分身!' : sc >= 35 ? '可疑' : sc <= -18 ? '较信任' : '中立';
          return `${seen.name}(${d < 160 ? '贴脸' : '同房'},${o.doingTaskId ? '做任务中,' : ''}${tag})`;
        })
        .join('、')
    : '眼前无人';

  const roleStatus =
    player.role === 'morphling'
      ? player.morph && now < player.morph.expiresAt
        ? ` | 当前伪装:${player.morph.name}(剩${Math.max(1, Math.ceil((player.morph.expiresAt - now) / 1000))}秒)`
        : ` | 已记样貌:${(engine.getRememberedMorphTargets?.(player) || []).map((f) => f.name).join('、') || '暂无'}`
      : player.role === 'pelican'
        ? ` | 肚中活口:${player.swallowedIds?.length || 0}人`
        : '';
  const menuText = options.map((o, i) => `[${i + 1}] ${o.desc}`).join('\n');
  const userBrief = [
    `我:${player.name} | 职业:${ROLES[player.role].name} | 性格人设:${player.persona} | 剧本:${player.ai.playbook?.summary || ''}${roleStatus}`,
    `当前房间:${radar.myRoom.name}(相邻:${radar.neighbors.join('、')}) | 停电:${radar.lightsOut ? '是' : '否'} | 可出刀:${radar.killReady ? '是' : '冷却中'}`,
    `眼前局势:${visibleSummary}`,
    player.ai.heardSound && now < player.ai.heardSound.expiresAt
      ? `🔊声音警报:刚才听见${player.ai.heardSound.roomName}方向传来打斗惨叫声！`
      : '',
    player.hardClues?.length ? `亲眼铁证:${player.hardClues.slice(-2).map((c) => c.text).join('；')}` : '',
    player.ai.strategyNotes?.length ? `私人战略笔记:${player.ai.strategyNotes.slice(-2).join('；')}` : '',
    player.ai.roundMemory?.length ? `跨轮记忆:${player.ai.roundMemory.slice(-2).join('；')}` : '',
    isWhisper ? `⚠️教练本轮耳麦密令(最高优先级):"${trigger.whisper.text}"` : '',
    `可选战术(请按你的性格与判断选1个编号):\n${menuText}`
  ]
    .filter(Boolean)
    .join('\n');

  const fastTacticalCfg =
    cfg && ['medium', 'high', 'max'].includes(String(cfg.thinkingEffort || '').toLowerCase())
      ? { ...cfg, thinkingEffort: 'low' }
      : cfg;
  fastSingleCompletion(
    fastTacticalCfg,
    [
      { role: 'system', content: buildTacticalSystemPrompt(player) },
      { role: 'user', content: userBrief }
    ],
    {
      maxTokens: 64,
      temperature: 0.22,
      timeoutMs: isWhisper ? 3200 : TACTICAL_LLM_TIMEOUT_MS + 400
    }
  )
    .then(({ content, latencyMs }) => {
      if (isStale()) return;
      const { chosen, reason } = parseChoiceReply(content, options);
      applyChosenOrder(player, chosen, reason, Date.now(), latencyMs, 'llm', options.length, isWhisper, myReqSeq);
    })
    .catch(() => {
      if (isStale()) return;
      if (trigger.kind === 'strategic_plan' || trigger.kind === 'room_encounter') return;
      const best = options[0];
      applyChosenOrder(player, best, best.reason || best.label, Date.now(), 1, 'local', options.length, isWhisper, myReqSeq);
    })
    .finally(() => {
      if ((player.ai?.tactical?.reqSeq || 0) === myReqSeq) {
        player.ai.tactical.busy = false;
      }
      globalInflight = Math.max(0, globalInflight - 1);
    });
}
