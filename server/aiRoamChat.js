import { getRoomAt, ROOMS, TASKS } from '../shared/manorMap.js';
import {
  isDuckRole,
  ROAM_CHAT_COOLDOWN_MS,
  ROAM_CHAT_LLM_TIMEOUT_MS,
  ROAM_CHAT_RANGE,
  ROLES
} from '../shared/protocol.js';
import { getPersonaTraits } from './aiMemory.js';
import { fastSingleCompletion, hasValidLlmConfig } from './fastLlm.js';
import { canPlayerSeePoint, dist2D } from './physics.js';

export const ROAM_INTERACTION_BADGES = {
  buddy_up: '🤝抱团',
  escort_task: '🛡️放风',
  wait_at_door: '🚪守门',
  check_alibi: '🔎对账',
  warn_suspect: '⚠️提醒',
  watch_cams: '📺监控',
  split_search: '🧭分工',
  keep_distance: '🚪避嫌',
  lure_isolate: '🎭邀约',
  rally_bell: '🔔摇人',
  power_team: '⚡修灯',
  duck_divert: '🤫声东击西',
  duck_ambush: '🤫联手围猎',
  duck_alibi: '🤫圆桌串供',
  duck_frame: '🤫假跳嫁祸',
  duck_reply: '🤫密谋回应',
  team: '🤝抱团',
  vouch: '🛡️放风',
  power: '⚡修灯',
  accuse: '🚪避嫌',
  bait: '🃏试探',
  bluff: '💬搭话',
  reply: '↩️回应'
};

const ROAM_INIT_PROMPT = `你是《AI娘庄园·推理对决》跑图时开着语音麦的真人玩家，刚在视野里撞见另一位玩家。
从系统给的几种互动方向里选 1 种，像朋友开黑一样自然随口说一句（带点活人语气和你的性格脾气，别像机器人背台词）。
严格按格式只输出一行：编号|6~22字真人开麦口语（直呼对方号数，不自曝身份、无引号换行）。
示例：1|哎3号咱俩绑一块走呗，单走怪慌的。`;

const ROAM_COMPANION_PROMPT = `你是《AI娘庄园·推理对决》跑图时开着语音麦的真人玩家，已经和搭档一起走了一段路（别装作刚偶遇，别再问“要不要抱团”）。
从沿途续聊方式里选 1 种，像真人开黑一样随口搭一句话。
严格按格式只输出一行：编号|6~22字真人开麦口语（直呼对方号数，无引号换行）。
示例：1|3号这边差不多了，顺路去厨房瞄一眼？`;

const ROAM_REPLY_PROMPT = `你是《AI娘庄园·推理对决》跑图时开着语音麦的真人玩家，正在接眼前玩家的话茬。
按你的职业、脾气和真实打算选 1 种态度，像真人语音一样随口回一句。
严格按格式只输出一行：编号|6~22字真人开麦口语（直呼对方号数，无引号换行）。
示例：1|行呀2号你带路，咱俩互相看着点。`;

const VALID_ROOMS_TEXT = ROOMS.map((r) => r.name).join('、');

const DUCK_HUDDLE_PROMPT = `你是《AI娘庄园·推理对决》里的坏鸭高玩，刚在无人角落碰到坏鸭队友（周围无好人/中立旁听，可自由密谋任何规则内战术）。
不要套模板，结合当前局势、剩余活人、破坏冷却与你的战略笔记，自己想出最刁钻的配合计划（声东击西、锁门双刀、假踩倒钩、圆桌统口径、诱杀神职、放火拖时间等皆可自由发挥）。
若提地点只准使用庄园真实房间名（${VALID_ROOMS_TEXT}），严禁编造地图外房间。
只输出一行 10~28 字的低声密谋（直呼队友号数，具体说到房间/行动或目标号数，无编号、无引号换行）。`;

const DUCK_HUDDLE_REPLY_PROMPT = `你是《AI娘庄园·推理对决》里的坏鸭高玩，队友刚趁周围没人向你低声提出密谋。
请独立判断该计划是否靠谱，自由敲定执行分工、提出更妙的补充，或提醒先分开避嫌。若提地点只准使用庄园真实房间名（${VALID_ROOMS_TEXT}）。
只输出一行 8~26 字的低声回应（直呼队友号数，无编号、无引号换行）。`;

export const DUCK_HUDDLE_INTENTS = new Set([
  'duck_divert',
  'duck_ambush',
  'duck_alibi',
  'duck_frame',
  'duck_reply'
]);

const MAX_CHAT_INFLIGHT = 3;
let chatInflight = 0;

function pickOne(arr) {
  return arr[Math.floor(Math.random() * arr.length)];
}

export function cleanCompleteRoamLine(raw, maxLen = 44) {
  let line = String(raw || '')
    .replace(/\r?\n/g, ' ')
    .replace(/^(回复|发言|我说|台词)[:：]\s*/, '')
    .replace(/^["'「“]+|["'」”]+$/g, '')
    .trim();
  if (!line) return '';
  if (line.length <= maxLen) return line;
  const cut = line.slice(0, maxLen);
  const lastPunc = Math.max(
    cut.lastIndexOf('。'),
    cut.lastIndexOf('！'),
    cut.lastIndexOf('？'),
    cut.lastIndexOf('~'),
    cut.lastIndexOf('，')
  );
  if (lastPunc >= 10) {
    const trimmed = cut.slice(0, lastPunc + 1);
    return trimmed.endsWith('，') ? trimmed.slice(0, -1) + '。' : trimmed;
  }
  return cut;
}

export function canChatMutually(a, b, engine, closedDoors) {
  if (!a?.alive || !b?.alive || a.swallowedBy || b.swallowedBy || a.id === b.id) return false;
  if (dist2D(a.x, a.y, b.x, b.y) > ROAM_CHAT_RANGE) return false;
  if (!canPlayerSeePoint(a, b.x, b.y, engine.lightsOut, closedDoors)) return false;
  if (engine.lightsOut && !canPlayerSeePoint(b, a.x, a.y, engine.lightsOut, closedDoors)) return false;
  return true;
}

/**
 * Checks whether two living Ducks are alone together with ZERO living non-Ducks
 * nearby or having line-of-sight (including Birdwatcher X-ray) on either Duck.
 */
export function isDuckHuddleSafe(a, b, engine, closedDoors) {
  if (!a?.alive || !b?.alive || a.swallowedBy || b.swallowedBy || a.id === b.id) return false;
  if (!isDuckRole(a.role) || !isDuckRole(b.role)) return false;
  if (!canChatMutually(a, b, engine, closedDoors)) return false;
  for (const o of engine.players || []) {
    if (!o.alive || o.swallowedBy || isDuckRole(o.role)) continue;
    if (dist2D(o.x, o.y, a.x, a.y) <= 340 || dist2D(o.x, o.y, b.x, b.y) <= 340) return false;
    if (
      canPlayerSeePoint(o, a.x, a.y, engine.lightsOut, closedDoors) ||
      canPlayerSeePoint(o, b.x, b.y, engine.lightsOut, closedDoors)
    ) {
      return false;
    }
  }
  return true;
}

export function buildDuckHuddleOptions(player, mate, roomName, engine) {
  const mateName = mate.name;
  const nonDucks = (engine.players || []).filter(
    (p) => p.alive && !p.swallowedBy && !isDuckRole(p.role) && p.role !== 'dodo'
  );
  const targetGood = nonDucks[0] || (engine.players || []).find((p) => p.alive && !p.swallowedBy && !isDuckRole(p.role));
  const targetGoodName = targetGood?.name || '好人';
  const huntPool = ['古董茶室', '幽暗地窖', '庄园厨房', '星空观象台', '配电室'].filter((r) => r !== roomName);
  const huntRoom = pickOne(huntPool.length ? huntPool : ['幽暗地窖', '古董茶室']);
  const opts = [];

  if (!engine.lightsOut && !engine.fireCrisis && engine.canSabotage?.(Date.now())) {
    const preferFire = engine.lastSabotageKind !== 'fire';
    opts.push({
      intent: 'duck_divert',
      planRoom: huntRoom,
      planTarget: targetGoodName,
      sabotageKind: preferFire ? 'fire' : 'lights',
      label: preferFire ? `放火声东击西(${huntRoom})` : `拉停电声东击西(${huntRoom})`,
      hint: preferFire
        ? `你去引发失火危机把好人引去关阀，让${mateName}去${huntRoom}收落单`
        : `你去拉停电制造混乱，让${mateName}趁黑去${huntRoom}偷袭落单`,
      sample: preferFire
        ? `${mateName}，我马上放火引开人群，你去${huntRoom}蹲落单！`
        : `${mateName}，我马上拉停电，你趁黑去${huntRoom}收落单！`
    });
  }

  opts.push({
    intent: 'duck_ambush',
    planRoom: huntRoom,
    planTarget: targetGoodName,
    label: `约定去${huntRoom}围猎`,
    hint: `约${mateName}一起或前后脚去${huntRoom}蹲落单好人，见机锁门双刀`,
    sample: `${mateName}，咱俩转去${huntRoom}蹲落单，撞见好人直接锁门双刀！`
  });

  opts.push({
    intent: 'duck_alibi',
    planRoom: roomName,
    planTarget: targetGoodName,
    label: `统一圆桌口供冲${targetGoodName}`,
    hint: `跟${mateName}提前对好口径：开会别互相打脸，齐心把水泼向${targetGoodName}`,
    sample: `${mateName}，待会开会咱俩互保别撞车，齐心把票冲到${targetGoodName}头上！`
  });

  const hasDet = engine.enabledRoles?.detective !== false;
  if (player.role === 'morphling' || hasDet) {
    const isMorph = player.role === 'morphling';
    opts.push({
      intent: 'duck_frame',
      planRoom: huntRoom,
      planTarget: targetGoodName,
      label: isMorph ? `变身嫁祸${targetGoodName}分工` : `悍跳侦探反咬${targetGoodName}`,
      hint: isMorph
        ? `你准备变身成${targetGoodName}去动手，让${mateName}在圆桌装好人顺手踩${targetGoodName}`
        : `开会你准备悍跳侦探反咬${targetGoodName}，让${mateName}装平民帮腔站边`,
      sample: isMorph
        ? `${mateName}，我找机会顶${targetGoodName}的脸动手，开会你装好人帮我踩他！`
        : `${mateName}，待会开会我跳侦探踩${targetGoodName}，你装好人帮我站边别撞车！`
    });
  }

  return opts.slice(0, 4);
}

export function buildDuckHuddleReplyOptions(player, incoming, engine) {
  const from = incoming.fromName;
  const nonDucks = (engine.players || []).filter(
    (p) => p.alive && !p.swallowedBy && !isDuckRole(p.role) && p.role !== 'dodo'
  );
  const pushName = incoming.planTarget || nonDucks[0]?.name || '好人';
  const planRoom = incoming.planRoom || '古董茶室';
  return [
    {
      stance: 'agree',
      intent: 'duck_reply',
      label: '敲定计划立刻执行',
      sample:
        incoming.intent === 'duck_divert'
          ? `收到${from}，我这就摸去${planRoom}等落单，开会齐票${pushName}！`
          : incoming.intent === 'duck_ambush'
            ? `行${from}，我跟你转去${planRoom}，见人直接关门动手！`
            : `稳的${from}，我装好人给你打掩护，开会一起冲${pushName}！`
    },
    {
      stance: 'split',
      intent: 'duck_reply',
      label: '先分开避嫌再按计划行动',
      sample: `明白${from}，咱别贴太久免得露馅，先分开，按说好的打！`
    }
  ];
}

function describeActivity(player, roomName, engine) {
  const tac = player.ai?.tactical;
  if (player.doingTaskId) {
    const t = TASKS.find((tk) => tk.id === player.doingTaskId);
    return t ? `正在${roomName}做「${t.label}」` : `正在${roomName}做任务`;
  }
  if (tac?.action === 'fix_power' && engine?.lightsOut) return '正赶往配电室修电闸';
  if (tac?.action === 'investigate_sound' && player.ai?.heardSound) {
    return `正去${player.ai.heardSound.roomName}查看刚才的响动`;
  }
  if (tac?.action === 'goto' && tac.roomName) return `正打算去${tac.roomName}`;
  if (tac?.action === 'follow' && tac.targetId && engine) {
    const partner = engine.players.find((p) => p.id === tac.targetId);
    if (partner) return `正跟着${partner.name}抱团同行`;
  }
  if (player.ai?.roamTarget?.roomName) return `正准备去${player.ai.roamTarget.roomName}`;
  const prevRoom = player.ai?.roomHistory?.slice(-2, -1)[0];
  return prevRoom && prevRoom !== roomName ? `刚从${prevRoom}走到${roomName}` : `正在${roomName}巡查`;
}

function getOtherTopSuspect(player, target, engine) {
  const aliveNames = new Set(
    engine.players.filter((p) => p.alive && !p.swallowedBy && p.id !== player.id && p.id !== target.id).map((p) => p.name)
  );
  let best = null;
  let bestScore = 24;
  for (const [name, sc] of (player.suspectScores || new Map()).entries()) {
    if (aliveNames.has(name) && sc >= bestScore) {
      bestScore = sc;
      best = { name, score: sc };
    }
  }
  return best;
}

export function isAlreadyTogether(player, target, now = Date.now()) {
  const myTac = player.ai?.tactical;
  const tgTac = target.ai?.tactical;
  if (myTac?.action === 'follow' && myTac.targetId === target.id && now < (myTac.expiresAt || 0)) return true;
  if (tgTac?.action === 'follow' && tgTac.targetId === player.id && now < (tgTac.expiresAt || 0)) return true;
  const lastTalk = player.ai?.chattedWithAt?.get(target.id) || 0;
  if (lastTalk > 0 && now - lastTalk < 70000) return true;
  const coCnt = player.ai?.coTravelCounts?.get(target.name) || 0;
  return coCnt >= 3;
}

/**
 * Builds 3~4 context-aware social interaction choices for character-to-character roaming dialogue.
 * Automatically switches to companion continuation options when two AIs are ALREADY walking together!
 */
export function buildRoamInteractionOptions(player, target, roomName, engine, now = Date.now()) {
  const role = player.role;
  const targetName = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, now).name : target.name;
  const sus = player.suspectScores.get(targetName) || 0;
  const prevRoom = player.ai?.roomHistory?.slice(-2, -1)[0] || '红毯宴会厅';
  const nextTask = player.tasks
    .filter((id) => !player.completedTasks.has(id))
    .map((id) => TASKS.find((t) => t.id === id))
    .find(Boolean);
  const myDest = nextTask?.roomName || '古典图书馆';
  const splitAlt = myDest === '庄园厨房' ? '幽暗地窖' : '庄园厨房';
  const otherSus = getOtherTopSuspect(player, target, engine);
  const aliveNames = engine.players.filter((p) => p.alive && !p.swallowedBy && p.id !== player.id).map((p) => p.name);
  const hasHardProof = Boolean(player.getTopHardSuspect?.(aliveNames, 95));
  const alreadyWalking = isAlreadyTogether(player, target, now);
  const opts = [];

  if (engine.lightsOut && !isDuckRole(role)) {
    opts.push({
      intent: 'power_team',
      label: '组队修电闸',
      hint: `约${targetName}一起冲配电室修灯防被偷袭`,
      sample: pickOne([`${targetName}停电了，一起冲配电室修灯！`, `${targetName}贴紧我，结伴去配电室。`])
    });
  }

  // Companion continuation menu when already walking/chatted together — NO amnesia re-introductions!
  if (alreadyWalking && role !== 'dodo') {
    if (role === 'canadian' && sus <= -6) {
      opts.push({
        intent: 'vouch',
        label: '悄悄向搭档透底我是加拿大',
        hint: `私下告诉信任的${targetName}自己是加拿大，提醒他若自己遇害重点盯报尸人`,
        sample: `${targetName}悄悄告诉你我是加拿大，万一我突然倒了，谁报我尸谁大概率刀或吞了我！`
      });
    }
    if (hasHardProof && sus < 30 && (player.meetingsLeft ?? 0) > 0 && !engine.lightsOut) {
      opts.push({
        intent: 'rally_bell',
        label: '拉搭档回宴会厅拍铃',
        hint: `握有铁证，让一路同行的${targetName}护送你回去拍铃`,
        sample: `${targetName}出大事了，别逛了快跟我回宴会厅拍铃！`
      });
    }
    if (sus >= 30) {
      opts.push({
        intent: 'keep_distance',
        label: '突然警觉要求分开',
        hint: `觉得同行的${targetName}举动不对劲，提出先分开走`,
        sample: `${targetName}你一路老贴着我，先分开走一段吧。`
      });
    }
    if (player.doingTaskId || target.doingTaskId) {
      opts.push({
        intent: 'escort_task',
        label: '继续互相放风',
        hint: `在${roomName}继续替搭档${targetName}看门口`,
        sample: player.doingTaskId
          ? `${targetName}先帮我盯会儿门，做完咱接着走。`
          : `${targetName}你安心清这个点，门口我替你看着。`
      });
    }
    if (player.ai?.heardSound) {
      const sr = player.ai.heardSound.roomName;
      opts.push({
        intent: 'warn_suspect',
        label: `提醒搭档去查${sr}`,
        hint: `告诉一路同行的${targetName}，刚才${sr}那边有动静`,
        sample: `${targetName}听见没，${sr}那边有响动，过去瞧一眼？`
      });
    } else if (otherSus) {
      opts.push({
        intent: 'warn_suspect',
        label: `跟搭档互通情报(${otherSus.name})`,
        hint: `一路走着顺口提醒${targetName}注意${otherSus.name}`,
        sample: `${targetName}待会开会留心下${otherSus.name}，刚才行踪有点怪。`
      });
    }
    opts.push(
      {
        intent: 'buddy_up',
        label: `商量下一站去${myDest}`,
        hint: `沿着当前同行节奏，问${targetName}下一站要不要顺路去${myDest}`,
        sample: pickOne([
          `${targetName}这边看完没？下一站顺路去${myDest}？`,
          `${targetName}清完${roomName}咱直接转去${myDest}吧。`
        ])
      },
      {
        intent: 'split_search',
        label: '商量分头查相邻房',
        hint: `问同行的${targetName}要不要在这分头查${splitAlt}和${myDest}`,
        sample: pickOne([
          `${targetName}咱俩别一直挤一块，你去${splitAlt}我去${myDest}？`,
          `${targetName}这里没异常，咱分开搜下左右两边？`
        ])
      }
    );
    if (!engine.lightsOut && roomName !== '壁炉书房' && opts.length < 4) {
      opts.push({
        intent: 'watch_cams',
        label: '顺路去壁炉书房瞄监控',
        hint: `提议搭档一起顺路去壁炉书房看一眼监控`,
        sample: `${targetName}顺路去壁炉书房扫一眼监控不？`
      });
    }
    return opts.slice(0, 4);
  }

  if (role === 'dodo') {
    opts.push(
      {
        intent: 'bait',
        label: '阴阳怪气钓鱼',
        hint: `故意显得鬼祟让${targetName}怀疑你`,
        sample: pickOne([`${targetName}别盯着我，我就路过。`, `${targetName}我在找东西，别跟着我！`])
      },
      {
        intent: 'keep_distance',
        label: '刻意撇清独行',
        hint: `拒绝抱团自己乱逛制造嫌疑`,
        sample: `${targetName}别贴我太近，我先走了。`
      },
      {
        intent: 'check_alibi',
        label: '反问套话',
        hint: `反问${targetName}行踪搅浑水`,
        sample: `${targetName}你鬼鬼祟祟从哪过来的？`
      }
    );
    return opts;
  }

  if (isDuckRole(role) || role === 'pelican') {
    const fakeRoom = player.ai.playbook?.fakeRoute?.[1] || '古典图书馆';
    const isolatedRoom = pickOne(['幽暗地窖', '配电室', '星空观象台', '古堡礼拜堂']);
    const scapegoat = engine.players.find(
      (p) =>
        p.alive &&
        !p.swallowedBy &&
        p.id !== player.id &&
        p.id !== target.id &&
        !(isDuckRole(role) && isDuckRole(p.role))
    );
    if (scapegoat) {
      opts.push({
        intent: 'warn_suspect',
        label: `散布假情报甩锅(${scapegoat.name})`,
        hint: `装热心好人，悄悄给${targetName}种草怀疑${scapegoat.name}的假消息`,
        sample: pickOne([
          `${targetName}留心下${scapegoat.name}，刚才见他在${fakeRoom}附近鬼鬼祟祟的。`,
          `${targetName}我刚在${fakeRoom}门口瞥见${scapegoat.name}匆匆溜走，待会开会盯紧他。`
        ])
      });
    }
    opts.push(
      {
        intent: 'lure_isolate',
        label: `诱骗去偏房(${isolatedRoom})`,
        hint: `找借口把${targetName}骗去偏僻的${isolatedRoom}制造落单机会`,
        sample: pickOne([
          `${targetName}，${isolatedRoom}好像有动静，一起去看看？`,
          `${targetName}陪我去趟${isolatedRoom}不？一个人有点虚。`
        ])
      },
      {
        intent: 'buddy_up',
        label: '装好人套近乎抱团',
        hint: `先和${targetName}结伴建立假信任`,
        sample: pickOne([
          `${targetName}刚从${fakeRoom}过来，咱俩抱团走一段？`,
          `${targetName}别单走呀，跟我绑一块清任务互保呗。`
        ])
      },
      {
        intent: 'check_alibi',
        label: '装正经盘问路线',
        hint: `打听${targetName}刚从哪来、有没有看到别人`,
        sample: pickOne([
          `${targetName}这附近看着挺静，你刚在哪边逛呢？`,
          `${targetName}一路过来有撞见其他人没？`
        ])
      },
      {
        intent: 'split_search',
        label: '提议分头脱身',
        hint: `找借口去${fakeRoom}和${targetName}分开`,
        sample: `${targetName}你查这边，我去${fakeRoom}转一圈。`
      }
    );
    return opts.slice(0, 4);
  }

  // --- GOOD FACTION RICH SOCIAL INTERACTION MENU ---
  if (hasHardProof && sus < 30 && (player.meetingsLeft ?? 0) > 0 && !engine.lightsOut) {
    opts.push({
      intent: 'rally_bell',
      label: '喊队友护送拍铃',
      hint: `握有铁证，叫${targetName}一起冲红毯宴会厅拍铃开会`,
      sample: `${targetName}有大情况！快跟我回宴会厅拍铃！`
    });
  }

  if (player.doingTaskId || target.doingTaskId) {
    opts.push({
      intent: 'escort_task',
      label: '你做任务，我放风',
      hint: player.doingTaskId ? `请${targetName}在门口替你放风` : `主动替正在做任务的${targetName}看门放风`,
      sample: player.doingTaskId
        ? `${targetName}你帮我放风，我做完这步任务一起走。`
        : `${targetName}你做任务，我在门口替你放风！`
    });
  } else if (sus < 20 && nextTask && nextTask.roomName === roomName) {
    opts.push({
      intent: 'wait_at_door',
      label: '在门口等我',
      hint: `请${targetName}在${roomName}门口稍等，自己快速清完任务一起走`,
      sample: `${targetName}你在门口等我一下，我清完这里就出来！`
    });
  }

  if (sus >= 30) {
    opts.push(
      {
        intent: 'keep_distance',
        label: '警告保持距离',
        hint: `觉得${targetName}可疑，警告对方别贴身尾随`,
        sample: pickOne([`${targetName}别贴我后面，保持点距离！`, `${targetName}你有点可疑，各自走吧。`])
      },
      {
        intent: 'check_alibi',
        label: '当面盘问行踪',
        hint: `追问${targetName}刚才在哪、为什么在${roomName}`,
        sample: `${targetName}你怎么突然出现在${roomName}？刚去哪了？`
      }
    );
  } else {
    opts.push({
      intent: 'buddy_up',
      label: '邀请组队抱团',
      hint: `拉${targetName}双人抱团做任务互相作证防单杀`,
      sample: pickOne([
        `${targetName}别落单，咱俩抱团互保走一轮？`,
        `${targetName}一起抱团去${myDest}清任务吧！`
      ])
    });
  }

  if (player.ai?.heardSound) {
    const sr = player.ai.heardSound.roomName;
    opts.push({
      intent: 'warn_suspect',
      label: `通报${sr}响动`,
      hint: `提醒${targetName}刚才${sr}方向传来惨叫/爆炸声`,
      sample: `${targetName}小心，刚才${sr}那边有惨叫，快去看看！`
    });
  } else if (otherSus) {
    opts.push({
      intent: 'warn_suspect',
      label: `悄悄提醒提防${otherSus.name}`,
      hint: `私下提醒${targetName}注意${otherSus.name}行为可疑`,
      sample: `${targetName}留个心眼，${otherSus.name}刚才挺可疑的。`
    });
  }

  if (opts.length < 4) {
    opts.push({
      intent: 'check_alibi',
      label: '路上互相报路线对账',
      hint: `先报自己从${prevRoom}来，顺手问${targetName}刚从哪来`,
      sample: pickOne([
        `${targetName}我刚从${prevRoom}过来，你刚在哪边清任务？`,
        `${targetName}报下坐标，我刚逛完${prevRoom}，这边安不安全？`
      ])
    });
  }

  if (opts.length < 4 && roomName !== '壁炉书房' && !engine.lightsOut) {
    opts.push({
      intent: 'watch_cams',
      label: '约去壁炉书房看监控',
      hint: `拉${targetName}结伴去壁炉书房盯监控抓钻管`,
      sample: `${targetName}走，咱俩去壁炉书房盯会儿监控？`
    });
  }

  if (opts.length < 4) {
    opts.push({
      intent: 'split_search',
      label: '分工查房清任务',
      hint: `约定你去${myDest}、${targetName}去${splitAlt}分头查`,
      sample: `${targetName}你查${splitAlt}，我去${myDest}，有事马上报。`
    });
  }

  return opts.slice(0, 4);
}

function pickLocalInitiation(player, target, roomName, engine, now = Date.now()) {
  const opts = buildRoamInteractionOptions(player, target, roomName, engine, now);
  const persona = player.persona || '';
  const targetName = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, now).name : target.name;
  const sus = player.suspectScores.get(targetName) || 0;
  const lastIntent = player.ai?.lastRoamIntent || '';
  // Weighted pick respecting urgency & personality while avoiding repeating the exact same intent back-to-back!
  if (engine.lightsOut && opts[0]?.intent === 'power_team') return opts[0];
  if (opts[0]?.intent === 'rally_bell' || opts[0]?.intent === 'escort_task') return opts[0];
  if (sus >= 30 && opts[0]?.intent === 'keep_distance') return opts[0];
  const freshOpts = opts.filter((o) => o.intent !== lastIntent);
  const pool = freshOpts.length ? freshOpts : opts;
  if (/抱团|稳健/.test(persona)) {
    const buddy = pool.find((o) => o.intent === 'buddy_up');
    if (buddy) return buddy;
  }
  if (/冷静|推理|细节/.test(persona)) {
    const alibi = pool.find((o) => o.intent === 'check_alibi' || o.intent === 'warn_suspect' || o.intent === 'watch_cams');
    if (alibi && Math.random() < 0.7) return alibi;
  }
  return pickOne(pool);
}

export function buildReplyOptions(player, incoming, roomName, engine) {
  const from = incoming.fromName;
  const role = player.role;
  const sus = player.suspectScores.get(from) || 0;
  const prevRoom = player.ai?.roomHistory?.slice(-2, -1)[0] || '红毯宴会厅';
  const lastSeen = [...(player.ai?.sightings || [])].reverse().find((s) => s.name !== from)?.name;
  const fakeRoom = player.ai?.playbook?.fakeRoute?.[1] || '古典图书馆';

  if (role === 'dodo') {
    return [
      { stance: 'refuse', label: '敷衍溜走钓鱼', sample: `${from}别管我，我先随便转转。` },
      { stance: 'counter', label: '反咬一口引怀疑', sample: `${from}你问这么多干嘛，先走了！` }
    ];
  }

  if (isDuckRole(role) || role === 'pelican') {
    if (incoming.intent === 'keep_distance' || incoming.intent === 'accuse') {
      return [
        { stance: 'defend', label: '镇定洗白走开', sample: `${from}别紧张，我刚从${fakeRoom}过来，先走了。` },
        { stance: 'agree', label: '顺势撤开避嫌', sample: `行${from}，那我先去${fakeRoom}做任务。` }
      ];
    }
    return [
      { stance: 'agree', label: '假意配合套近乎', sample: `行啊${from}，我刚从${fakeRoom}来，一起走一段。` },
      { stance: 'refuse', label: '找借口脱单猎杀', sample: `不了${from}，我先去${fakeRoom}，回头圆桌见。` }
    ];
  }

  const opts = [];
  if (incoming.intent === 'check_alibi') {
    const alibiStr = lastSeen ? `刚从${prevRoom}过来，路上见过${lastSeen}。` : `刚从${prevRoom}做任务过来。`;
    opts.push(
      { stance: 'alibi', label: '如实报路线互证', sample: `${from}我${alibiStr}一起走吗？` },
      { stance: 'counter', label: '报路线并反问对方', sample: `${from}我${alibiStr}你刚在哪？` }
    );
  } else if (incoming.intent === 'keep_distance' || incoming.intent === 'accuse') {
    opts.push(
      { stance: 'defend', label: '表明清白主动避嫌', sample: `${from}别误会，我在${roomName}清任务，先走开。` },
      { stance: 'alibi', label: '报出路线自证', sample: `${from}真不是我，刚从${prevRoom}过来。` }
    );
  } else if (incoming.intent === 'warn_suspect') {
    opts.push(
      { stance: 'agree', label: '收到提醒一起防备', sample: `收到${from}，咱俩靠紧点互相照应！` },
      { stance: 'split', label: '收到情报立刻去查', sample: `谢了${from}，我这就过去盯着看。` }
    );
  } else if (incoming.intent === 'rally_bell') {
    opts.push(
      { stance: 'agree', label: '立刻护送一起拍铃', sample: `走${from}！我护着你回宴会厅拍铃！` },
      { stance: 'refuse', label: '怀疑有诈拒绝同行', sample: `等等${from}，我先看看情况再去。` }
    );
  } else {
    // buddy_up / escort_task / wait_at_door / watch_cams / split_search / lure_isolate / power_team
    const partnerObj = engine.players?.find((p) => p.name === from) || null;
    const relScore = player.ai?.relationScores?.get(from) || 0;
    const partnerCred = partnerObj?.ai?.credibility || 0;
    const traits = getPersonaTraits(player);
    const distrustByHistory = relScore <= -15 || partnerCred <= -20;

    if (distrustByHistory) {
      opts.push({
        stance: 'refuse',
        label: '因上轮芥蒂/失信婉拒同行',
        sample:
          partnerCred <= -20
            ? `先不了${from}，你之前说话不太靠谱，我先自己走。`
            : `先不了${from}，上轮你还怀疑过我，咱先各走各的吧。`
      });
    } else if (sus >= 25 || (incoming.intent === 'lure_isolate' && (traits.cautious || Math.random() < 0.65))) {
      opts.push({
        stance: 'refuse',
        label: '保持警惕婉拒',
        sample: `不了${from}，那边太偏了，咱各走各的吧。`
      });
    }
    opts.push({
      stance: 'agree',
      label:
        incoming.intent === 'watch_cams'
          ? '同意一起看监控'
          : incoming.intent === 'split_search'
            ? '同意分工查房'
            : incoming.intent === 'wait_at_door'
              ? '答应在门口等搭档'
              : incoming.intent === 'escort_task'
                ? '答应替搭档放风'
                : '欣然同意抱团',
      sample:
        incoming.intent === 'power_team' || (incoming.intent === 'power' && engine.lightsOut)
          ? `好，${from}带路，一起去配电室修灯！`
          : incoming.intent === 'watch_cams'
            ? `走${from}，去壁炉书房盯监控！`
            : incoming.intent === 'split_search'
              ? `行${from}，分头查，发现异常马上报！`
              : incoming.intent === 'wait_at_door'
                ? `行${from}，你快进去吧，我在门口等你！`
                : incoming.intent === 'escort_task'
                  ? `没问题${from}，你做任务，我在门口放风！`
                  : `好啊${from}，咱俩抱团互证！`
    });
    if (opts.length < 2) {
      opts.push({ stance: 'refuse', label: '先清手头任务暂不同行', sample: `先不了${from}，我清完这步任务再汇合。` });
    }
  }
  return opts.slice(0, 3);
}

function parseChoiceLine(raw, options, maxLen = 26) {
  const clean = String(raw || '').trim().split(/\r?\n/)[0] || '';
  const m = clean.match(/^(\d+)\s*[|｜:：]\s*(.+)$/);
  if (m) {
    const idx = Math.max(1, Math.min(options.length, Number(m[1]))) - 1;
    const line = cleanCompleteRoamLine(m[2], maxLen);
    return { picked: options[idx], line: line || options[idx].sample };
  }
  const line = cleanCompleteRoamLine(clean, maxLen);
  return { picked: options[0], line: line || options[0].sample };
}

function setSyncOrder(player, action, opts, now) {
  const prevTac = player.ai.tactical;
  player.ai.tactical = {
    action,
    targetId: opts.targetId || null,
    roomName: opts.roomName || '',
    statusText: opts.statusText || '',
    expiresAt: now + (opts.durationMs || 10000),
    busy: false,
    lastAskedAt: prevTac?.lastAskedAt || 0,
    latencyMs: 1,
    source: 'chat_sync'
  };
  player.ai.pauseUntil = 0;
}

function syncDuckHuddlePlan(player, partner, text, incoming, engine, now, chosenIntent, pickedMeta = {}) {
  if (!isDuckRole(player.role) || !partner || !isDuckRole(partner.role)) return;
  const intent =
    chosenIntent && chosenIntent !== 'duck_reply'
      ? chosenIntent
      : /放火|失火|停电|拉闸|关阀/.test(text)
        ? 'duck_divert'
        : /蹲|围猎|双刀|锁门|堵/.test(text)
          ? 'duck_ambush'
          : /跳|假|变身|嫁祸|倒钩/.test(text)
            ? 'duck_frame'
            : incoming?.intent || 'duck_alibi';
  const mentionedRoom = ROOMS.find((r) => text.includes(r.name) || text.includes(r.name.slice(-2)));
  const planRoom = mentionedRoom?.name || pickedMeta.planRoom || incoming?.planRoom || '';
  const targetGood = engine.players.find(
    (p) => p.alive && !isDuckRole(p.role) && text.includes(p.name)
  );
  const planTarget = targetGood?.name || pickedMeta.planTarget || incoming?.planTarget || '';
  const roundNo = (engine.roundNumber || 0) + 1;
  const summary = `${player.name}与${partner.name}密谋：“${text}”`;

  for (const duck of [player, partner]) {
    if (!duck.alive) continue;
    duck.ai.duckPlan = {
      round: roundNo,
      intent: incoming ? incoming.intent : intent,
      roomName: planRoom || duck.ai.duckPlan?.roomName || '',
      targetName: planTarget || duck.ai.duckPlan?.targetName || '',
      summary,
      at: now
    };
    engine.recordStrategyNote?.(duck, `双狼密谋：${text}`, roundNo);
  }

  const tac = player.ai.tactical;
  const busyStrike = tac?.action && now < tac.expiresAt && ['strike', 'ambush_kill', 'vent', 'morph'].includes(tac.action);
  if (busyStrike || now < (player.ai.fleeAfterKillUntil || 0)) return;

  if (!incoming && intent === 'duck_divert') {
    const useFire = /放火|失火|关阀/.test(text) || pickedMeta.sabotageKind === 'fire';
    if (!engine.lightsOut && !engine.fireCrisis && engine.canSabotage?.(now)) {
      if (useFire) {
        engine.triggerFireCrisis?.(player, now);
      } else {
        engine.triggerLightsOut?.(player, now);
      }
    }
    return;
  }

  if (incoming && incoming.intent === 'duck_divert' && planRoom) {
    setSyncOrder(
      player,
      'goto',
      { roomName: planRoom, statusText: `🤫 配合队友声东击西，摸往${planRoom}猎杀`, durationMs: 14000 },
      now
    );
    return;
  }

  if ((intent === 'duck_ambush' || incoming?.intent === 'duck_ambush') && planRoom && !/分开/.test(text)) {
    setSyncOrder(
      player,
      'goto',
      { roomName: planRoom, statusText: `🤫 按密谋赶往${planRoom}联手围猎`, durationMs: 13000 },
      now
    );
    return;
  }

  if (incoming && /分开|避嫌/.test(text)) {
    setSyncOrder(player, 'avoid', { targetId: partner.id, statusText: `🤫 密谋完毕，与队友分开避嫌`, durationMs: 5500 }, now);
  }
}

/**
 * Keeps AI words, movement, and social memory 100% aligned across all 10 interaction types!
 */
export function syncActionWithChat(player, partner, text, incoming, engine, now, chosenIntent = '', pickedMeta = {}) {
  if (!player?.alive || !text) return;
  if (
    pickedMeta?.secretDuck ||
    incoming?.secretDuck ||
    DUCK_HUDDLE_INTENTS.has(chosenIntent) ||
    DUCK_HUDDLE_INTENTS.has(incoming?.intent)
  ) {
    syncDuckHuddlePlan(player, partner, text, incoming, engine, now, chosenIntent, pickedMeta);
    return;
  }
  const tac = player.ai.tactical;
  const urgentActions = new Set([
    'strike', 'ambush_kill', 'call_bell', 'vent', 'investigate_sound', 'morph', 'inspect', 'pelican_eat'
  ]);
  const isUrgent = Boolean(tac?.action && now < tac.expiresAt && urgentActions.has(tac.action));
  const fleeing = isDuckRole(player.role) && now < player.ai.fleeAfterKillUntil;
  const intent = chosenIntent || incoming?.intent || '';
  const isRefusal = /不了|不去|先走了|先走一步|别跟|各自|算了|没空|太偏|先不了|先走开|不要一起|不一起|别一起/.test(text);

  // 1. Intel & Alibi Memory Sync (always runs — even if player is busy!)
  const mentionedRoom = ROOMS.find((r) => text.includes(r.name) || text.includes(r.name.slice(-2)));
  const speakerName = engine.getDisplayedIdentity(player, now).name;
  const partnerName = partner ? engine.getDisplayedIdentity(partner, now).name : '';
  const wantsBuddy = /一起|顺路|结伴|跟你|搭伙|放风|贴着走|走一段|抱团|互保|互证|照应|护着|门口等/.test(text);
  const agreedToWalk = incoming && partner?.alive && !isRefusal &&
    (wantsBuddy || ['buddy_up', 'escort_task', 'wait_at_door', 'power_team', 'team', 'vouch', 'lure_isolate'].includes(incoming.intent));
  if (agreedToWalk) {
    const room = getRoomAt(player.x, player.y).name;
    // Record oral agreement honestly (score 0: oral promise alone does NOT verify staying together!)
    player.addClue(`在${room}与${partnerName}约定抱团同行（口头约定）`, partnerName, 0, now);
    partner.addClue(`在${room}与${speakerName}约定抱团同行（口头约定）`, speakerName, 0, now);
    if (incoming.intent === 'wait_at_door' || /门口等/.test(text)) {
      engine.createCommitment?.(partner, player, 'wait_at_door', room, now);
    } else if (incoming.intent === 'escort_task' || /放风/.test(text)) {
      engine.createCommitment?.(partner, player, 'escort_task', room, now);
    } else if (incoming.intent === 'power_team' || (engine.lightsOut && /修灯|修电|配电/.test(text))) {
      engine.createCommitment?.(partner, player, 'fix_power_together', room, now);
    }
  }
  if (partner?.alive) {
    // Alibi sharing: record what room `player` just claimed coming from into `partner`'s clue log!
    if (mentionedRoom && /刚从|刚才在|来/.test(text)) {
      partner.addClue(
        `在${getRoomAt(player.x, player.y).name}路上闲聊：${speakerName}自称刚从${mentionedRoom.name}来`,
        null,
        0,
        now
      );
    }
    if (/我是加拿大/.test(text) && ROLES[partner.role].faction === 'goose') {
      partner.addClue(
        `${speakerName}路上悄悄透露自己是加拿大（若${speakerName}遇害，报尸人极可能触发了1秒自动报警！）`,
        null,
        0,
        now
      );
    }
    // Warning / intel sharing: pass soft caution on a named 3rd suspect or scream room to partner!
    if (intent === 'warn_suspect' && !incoming) {
      const mentionedTarget = engine.players.find(
        (p) => p.alive && p.id !== player.id && p.id !== partner.id && text.includes(p.name)
      );
      if (mentionedTarget && ROLES[partner.role].faction === 'goose') {
        const curSc = partner.suspectScores.get(mentionedTarget.name) || 0;
        if (curSc < 50) {
          partner.addClue(
            `${speakerName}路上悄悄提醒提防${mentionedTarget.name}（单方面口头说法，未必属实）`,
            mentionedTarget.name,
            10,
            now
          );
        }
      }
      if (mentionedRoom && /惨叫|动静|爆炸|尸体/.test(text) && ROLES[partner.role].faction === 'goose') {
        setSyncOrder(
          partner,
          'goto',
          { roomName: mentionedRoom.name, statusText: `🔊 听${speakerName}提醒，赶往${mentionedRoom.name}查看`, durationMs: 11000 },
          now
        );
      }
    }
  }

  if (isUrgent || fleeing) return;

  // 2. Lights-out power team
  if (engine.lightsOut && /配电室|修闸|修灯|电闸/.test(text) && !isDuckRole(player.role) && !isRefusal) {
    setSyncOrder(player, 'fix_power', { roomName: '配电室', statusText: '⚡ 结伴赶往配电室修灯', durationMs: 15000 }, now);
    return;
  }

  // 3. Keep distance / refusal -> actively separate instead of magnetically sticking!
  if (intent === 'keep_distance' || (incoming?.intent === 'keep_distance' && !isDuckRole(player.role))) {
    if (partner?.alive) {
      setSyncOrder(player, 'avoid', { targetId: partner.id, statusText: `🚪 保持距离避开 ${partnerName}`, durationMs: 6500 }, now);
      if (!incoming) {
        player.addClue(`感觉${partnerName}贴身尾随，已出言警告保持距离`, partnerName, 8, now);
      }
    }
    return;
  }
  if (incoming && isRefusal && partner?.alive) {
    setSyncOrder(player, 'avoid', { targetId: partner.id, statusText: `🚶 婉拒同行，与 ${partnerName} 分开`, durationMs: 5000 }, now);
    return;
  }

  // 4. Rally to ring emergency bell together!
  if ((intent === 'rally_bell' || incoming?.intent === 'rally_bell') && !isRefusal && !engine.lightsOut) {
    if (!incoming && (player.meetingsLeft ?? 0) > 0) {
      setSyncOrder(player, 'call_bell', { roomName: '红毯宴会厅', statusText: '🔔 喊队友护送回宴会厅拍铃', durationMs: 14000 }, now);
      return;
    }
    if (incoming && partner?.alive) {
      setSyncOrder(player, 'follow', { targetId: partner.id, statusText: `🔔 护送 ${partnerName} 回宴会厅拍铃`, durationMs: 11000 }, now);
      return;
    }
  }

  // 5. Watch CCTV cameras together in Study!
  if ((intent === 'watch_cams' || incoming?.intent === 'watch_cams') && /书房|监控/.test(text) && !isRefusal) {
    setSyncOrder(
      player,
      'goto',
      { roomName: '壁炉书房', statusText: `📺 结伴去壁炉书房看监控`, durationMs: 14000 },
      now
    );
    return;
  }

  // 6. Explicit destination room mentioned (e.g., split_search / lure_isolate / goto)
  if (mentionedRoom && /去|往|到|走|查|看/.test(text) && !isRefusal && !/刚从/.test(text)) {
    if (engine.hasActiveKeeperCommitment?.(player.id)) return;
    setSyncOrder(
      player,
      'goto',
      { roomName: mentionedRoom.name, statusText: `🧭 按约定前往${mentionedRoom.name}`, durationMs: 14000 },
      now
    );
    return;
  }

  if (agreedToWalk && (ROLES[player.role].faction === 'goose' || isDuckRole(player.role))) {
    const partnerFollowingMe =
      partner?.ai?.tactical?.action === 'follow' &&
      partner.ai.tactical.targetId === player.id &&
      now < (partner.ai.tactical.expiresAt || 0);
    if (!partnerFollowingMe) {
      const isEscort = incoming.intent === 'escort_task' || incoming.intent === 'vouch' || /放风/.test(text);
      setSyncOrder(player, 'follow', {
        targetId: partner.id,
        statusText: isEscort ? `🛡️ 替 ${partnerName} 放风护航` : `🤝 与 ${partnerName} 抱团同行`,
        durationMs: isEscort ? 6500 : 12000
      }, now);
    }
  }
}

function generateChatText(player, target, roomName, engine, options, defaultPick, incoming, now, chatOpts = {}) {
  const secretDuck = Boolean(chatOpts.secretDuck || incoming?.secretDuck);
  const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
  const fallbackIntent = secretDuck ? (incoming ? 'duck_reply' : defaultPick.intent) : incoming ? 'reply' : defaultPick.intent;
  const fallbackText = defaultPick.sample;
  const postOpts = secretDuck
    ? {
        secretDuck: true,
        planRoom: defaultPick.planRoom || incoming?.planRoom || '',
        planTarget: defaultPick.planTarget || incoming?.planTarget || ''
      }
    : {};

  if (!hasValidLlmConfig(cfg) || chatInflight >= MAX_CHAT_INFLIGHT) {
    engine.postRoamChat(player, target, fallbackText, fallbackIntent, now, Boolean(incoming), incoming?.chatId || null, postOpts);
    syncActionWithChat(player, target, fallbackText, incoming, engine, now, defaultPick.intent || fallbackIntent, {
      ...defaultPick,
      secretDuck
    });
    return;
  }

  player.ai.chatBusy = true;
  chatInflight++;

  const targetDispName = secretDuck
    ? target.name
    : engine.getDisplayedIdentity
      ? engine.getDisplayedIdentity(target, now).name
      : target.name;
  const alreadyWalking = !incoming && !secretDuck && isAlreadyTogether(player, target, now);
  const myActivity = describeActivity(player, roomName, engine);
  const targetActivity = describeActivity(target, getRoomAt(target.x, target.y).name, engine);
  const sus = player.suspectScores.get(targetDispName) || 0;
  const relation = secretDuck
    ? `坏鸭队友(${ROLES[target.role].name})，周围无人可安全低声密谋`
    : alreadyWalking
      ? '正一路同行中（已认识，别装作刚偶遇）'
      : sus >= 30
        ? '怀疑对方可能是坏鸭'
        : sus <= -14
          ? '觉得对方偏可信'
          : '暂不清楚对方身份';
  const menuText = options.map((o, i) => `${i + 1}.【${o.label}】${o.hint || o.sample}`).join('\n');

  const systemPrompt = secretDuck
    ? incoming
      ? DUCK_HUDDLE_REPLY_PROMPT
      : DUCK_HUDDLE_PROMPT
    : incoming
      ? ROAM_REPLY_PROMPT
      : alreadyWalking
        ? ROAM_COMPANION_PROMPT
        : ROAM_INIT_PROMPT;
  const aliveNonDucks = secretDuck
    ? (engine.players || []).filter((p) => p.alive && !p.swallowedBy && !isDuckRole(p.role)).map((p) => p.name)
    : [];
  const sabotageReady = secretDuck ? (!engine.lightsOut && !engine.fireCrisis && Boolean(engine.canSabotage?.(now))) : false;
  const myNotes = secretDuck && player.ai?.strategyNotes?.length ? player.ai.strategyNotes.slice(-2).join('；') : '';
  const userMsg = secretDuck
    ? incoming
      ? [
          `我是${player.name}(${ROLES[player.role].name}) | 性格:${player.persona}`,
          `当前房间:${roomName} | 存活非坏鸭:${aliveNonDucks.join('、') || '无'} | 破坏就绪:${sabotageReady ? '可放火或停电' : '冷却中'}`,
          myNotes ? `我的战略笔记:${myNotes}` : '',
          `队友${incoming.fromName}低声密谋：“${incoming.text}”`,
          `请自由敲定配合或提出更妙的打法（直接输出一行低声回应，直呼${incoming.fromName}）！`
        ]
          .filter(Boolean)
          .join('\n')
      : [
          `我是${player.name}(${ROLES[player.role].name}) | 性格:${player.persona}`,
          `当前房间:${roomName} | 队友:${targetDispName}(${ROLES[target.role].name}) | 存活非坏鸭:${aliveNonDucks.join('、') || '无'}`,
          `破坏就绪:${sabotageReady ? '可引发双阀失火危机或拉停电' : '冷却中'} | 我可出刀:${engine.canPlayerKill?.(player, now) ? '是' : '否'}`,
          myNotes ? `我的战略笔记:${myNotes}` : '',
          `周围完全无人旁听，请自由向${targetDispName}提出一个规则内的高手配合计划（直接输出一行低声密谋，直呼${targetDispName}）！`
        ]
          .filter(Boolean)
          .join('\n')
    : incoming
      ? [
          `我是${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}`,
          `此刻行动:${myActivity} | 对${incoming.fromName}关系:${relation} | 停电:${engine.lightsOut ? '是' : '否'} | 失火:${engine.fireCrisis ? '是' : '否'}`,
          `在${incoming.roomName || roomName}，${incoming.fromName}对我说：“${incoming.text}”`,
          `【可选回应方式】\n${menuText}`,
          `请选 1 项并输出「编号|一句自然回复」（直呼${incoming.fromName}）！`
        ].join('\n')
      : [
          `我是${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}`,
          `此刻行动:${myActivity} | 当前房间:${roomName} | 停电:${engine.lightsOut ? '是' : '否'} | 失火:${engine.fireCrisis ? '是' : '否'}`,
          `眼前玩家:${targetDispName}（${targetActivity}，关系:${relation}）`,
          `【可选互动方式】\n${menuText}`,
          `请按你的职业与性格选 1 项，输出「编号|一句自然口语」（直呼${targetDispName}，换个自然说法别复读）！`
        ].join('\n');

  // Casual roam banter must respond immediately (<1s) instead of spending 10s deep-thinking in silence!
  const banterCfg = cfg ? { ...cfg, thinkingEffort: 'none' } : cfg;
  const { matchSeq, roundNumber } = engine;
  const stillInSameRoam = () =>
    engine.phase === 'roam' && engine.matchSeq === matchSeq && engine.roundNumber === roundNumber && player.alive;
  fastSingleCompletion(
    banterCfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMsg }
    ],
    { maxTokens: secretDuck ? 64 : 42, temperature: 0.78, timeoutMs: ROAM_CHAT_LLM_TIMEOUT_MS }
  )
    .then(({ content }) => {
      if (!stillInSameRoam()) return;
      const doneNow = Date.now();
      const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(doneNow) : [];
      if (secretDuck ? !isDuckHuddleSafe(player, target, engine, closedDoors) : !canChatMutually(player, target, engine, closedDoors)) {
        return;
      }
      // Live Morphling check: if target just demorphed right in front of us mid-chat, catch the frame instead of calling the wrong seat name!
      const curDispName = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, doneNow).name : target.name;
      if (!secretDuck && curDispName !== targetDispName) {
        if (!isDuckRole(player.role)) {
          const rm = getRoomAt(target.x, target.y).name;
          player.addClue(`亲眼看见 ${target.name} 在 ${rm} 当面解除变身露出真容（铁变形鸭！）`, target.name, 100, doneNow);
        }
        return;
      }
      let picked = defaultPick;
      let line = fallbackText;
      if (secretDuck) {
        const freeLine = cleanCompleteRoamLine(String(content || '').replace(/^\d+\s*[|｜:：]\s*/, ''), 36);
        line = freeLine || fallbackText;
        const inferredIntent = incoming
          ? 'duck_reply'
          : /放火|失火|停电|拉闸|关阀/.test(line)
            ? 'duck_divert'
            : /蹲|围猎|双刀|锁门|堵/.test(line)
              ? 'duck_ambush'
              : /跳|假|变身|嫁祸|倒钩/.test(line)
                ? 'duck_frame'
                : 'duck_alibi';
        picked = { ...defaultPick, intent: inferredIntent };
      } else {
        const parsed = parseChoiceLine(content, options, 26);
        picked = parsed.picked;
        line = parsed.line;
      }
      const finalIntent = secretDuck ? (incoming ? 'duck_reply' : picked.intent || fallbackIntent) : incoming ? 'reply' : picked.intent || fallbackIntent;
      if (!incoming) player.ai.lastRoamIntent = finalIntent;
      const resolvedPostOpts = secretDuck
        ? {
            secretDuck: true,
            planRoom: picked.planRoom || incoming?.planRoom || '',
            planTarget: picked.planTarget || incoming?.planTarget || ''
          }
        : {};
      engine.postRoamChat(player, target, line, finalIntent, doneNow, Boolean(incoming), incoming?.chatId || null, resolvedPostOpts);
      syncActionWithChat(player, target, line, incoming, engine, doneNow, picked.intent || finalIntent, {
        ...picked,
        secretDuck
      });
    })
    .catch(() => {
      if (!stillInSameRoam()) return;
      const doneNow = Date.now();
      const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(doneNow) : [];
      if (secretDuck ? !isDuckHuddleSafe(player, target, engine, closedDoors) : !canChatMutually(player, target, engine, closedDoors)) {
        return;
      }
      const curDispName = engine.getDisplayedIdentity ? engine.getDisplayedIdentity(target, doneNow).name : target.name;
      if (!secretDuck && curDispName !== targetDispName) return;
      if (!incoming) player.ai.lastRoamIntent = fallbackIntent;
      engine.postRoamChat(player, target, fallbackText, fallbackIntent, doneNow, Boolean(incoming), incoming?.chatId || null, postOpts);
      syncActionWithChat(player, target, fallbackText, incoming, engine, doneNow, defaultPick.intent || fallbackIntent, {
        ...defaultPick,
        secretDuck
      });
    })
    .finally(() => {
      player.ai.chatBusy = false;
      chatInflight = Math.max(0, chatInflight - 1);
    });
}

/**
 * Non-blocking character-to-character proximity interactions during roam:
 * Supports 10 rich social moves (buddy_up, escort_task, check_alibi, warn_suspect, watch_cams,
 * split_search, keep_distance, lure_isolate, rally_bell, power_team) with real movement & memory sync!
 */
export function stepAIRoamChat(player, engine, now) {
  if (!player.alive || player.swallowedBy || player.ai.chatBusy) return;
  if (player.morph && now < player.morph.expiresAt) return;
  if (player.bomb && now >= player.bomb.armedAt) return;
  if (player.ai.fleeBombUntil && now < player.ai.fleeBombUntil) return;
  const ai = player.ai;
  const roomName = getRoomAt(player.x, player.y).name;
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];

  // 1. Reply to incoming social interaction ONLY if sender is still mutually visible
  if (ai.pendingChat) {
    if (now < ai.pendingChat.replyAt) return;
    const incoming = ai.pendingChat;
    ai.pendingChat = null;
    const sender = engine.players.find((p) => p.id === incoming.fromId && p.alive && !p.swallowedBy);
    if (!sender) return;
    if (incoming.secretDuck) {
      if (!isDuckHuddleSafe(player, sender, engine, closedDoors)) return;
      ai.lastChatAt = now;
      if (!ai.chattedWithAt) ai.chattedWithAt = new Map();
      ai.chattedWithAt.set(sender.id, now);
      const replyOpts = buildDuckHuddleReplyOptions(player, incoming, engine);
      generateChatText(player, sender, roomName, engine, replyOpts, replyOpts[0], incoming, now, { secretDuck: true });
      return;
    }
    if (!canChatMutually(player, sender, engine, closedDoors)) return;
    ai.lastChatAt = now;
    if (!ai.chattedWithAt) ai.chattedWithAt = new Map();
    ai.chattedWithAt.set(sender.id, now);
    const replyOpts = buildReplyOptions(player, incoming, roomName, engine);
    generateChatText(player, sender, roomName, engine, replyOpts, replyOpts[0], incoming, now);
    return;
  }

  // 2. Initiate a rich contextual social interaction with a nearby visible player
  if (ai.lastChatAt > 0 && now - ai.lastChatAt < ROAM_CHAT_COOLDOWN_MS) return;
  if (now - engine.roamStartedAt < 4500) return;
  if (isDuckRole(player.role) && now < ai.fleeAfterKillUntil) return;

  if (!ai.chattedWithAt) ai.chattedWithAt = new Map();

  // 2a. Priority: two living Ducks alone with ZERO non-Duck witnesses -> private tactical huddle!
  if (isDuckRole(player.role)) {
    const safeMate = engine.players.find((o) => {
      if (!isDuckHuddleSafe(player, o, engine, closedDoors)) return false;
      const lastHuddle = Math.max(ai.lastDuckHuddleAt || 0, o.ai?.lastDuckHuddleAt || 0);
      return !lastHuddle || now - lastHuddle >= 35000;
    });
    if (safeMate) {
      const huddleOpts = buildDuckHuddleOptions(player, safeMate, roomName, engine);
      const defaultPick = huddleOpts[0];
      ai.lastChatAt = now;
      ai.lastDuckHuddleAt = now;
      if (safeMate.ai) safeMate.ai.lastDuckHuddleAt = now;
      ai.chattedWithAt.set(safeMate.id, now);
      generateChatText(player, safeMate, roomName, engine, huddleOpts, defaultPick, null, now, { secretDuck: true });
      return;
    }
  }

  const target = engine.players.find((o) => {
    if (!o.alive || o.id === player.id) return false;
    if (!canChatMutually(player, o, engine, closedDoors)) return false;
    if (o.ai?.lastChatAt && now - o.ai.lastChatAt < 5500) return false;
    const pairGap = isAlreadyTogether(player, o, now) ? 24000 : 18000;
    const lastPair = Math.max(ai.chattedWithAt.get(o.id) || 0, o.ai?.chattedWithAt?.get(player.id) || 0);
    return !lastPair || now - lastPair >= pairGap;
  });
  if (!target) return;

  const initOpts = buildRoamInteractionOptions(player, target, roomName, engine, now);
  const defaultPick = pickLocalInitiation(player, target, roomName, engine, now);
  ai.lastChatAt = now;
  ai.chattedWithAt.set(target.id, now);
  generateChatText(player, target, roomName, engine, initOpts, defaultPick, null, now);
}
