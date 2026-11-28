import { getRoomAt, ROOMS, TASKS } from '../shared/manorMap.js';
import {
  isDuckRole,
  ROAM_CHAT_COOLDOWN_MS,
  ROAM_CHAT_LLM_TIMEOUT_MS,
  ROAM_CHAT_RANGE,
  ROLES
} from '../shared/protocol.js';
import { fastSingleCompletion, hasValidLlmConfig } from './fastLlm.js';
import { canPlayerSeePoint, dist2D } from './physics.js';

export const ROAM_INTERACTION_BADGES = {
  buddy_up: '🤝抱团',
  escort_task: '🛡️放风',
  check_alibi: '🔎对账',
  warn_suspect: '⚠️提醒',
  watch_cams: '📺监控',
  split_search: '🧭分工',
  keep_distance: '🚪避嫌',
  lure_isolate: '🎭邀约',
  rally_bell: '🔔摇人',
  power_team: '⚡修灯',
  team: '🤝抱团',
  vouch: '🛡️放风',
  power: '⚡修灯',
  accuse: '🚪避嫌',
  bait: '🃏试探',
  bluff: '💬搭话',
  reply: '↩️回应'
};

const ROAM_INIT_PROMPT = `你是《AI娘庄园·推理对决》跑图时的真人玩家，刚在视野里遇到另一位玩家。
系统给了你 3~4 种当前合理的互动方式，请按你的职业、人设和对他的信任度选 1 种，说出自然口语。
严格按格式只输出一行：编号|8~20字的一句大白话（直呼对方号数，不废话、不自曝身份、无引号换行）。
示例：1|3号咱俩抱团互保走一轮？`;

const ROAM_REPLY_PROMPT = `你是《AI娘庄园·推理对决》跑图时的真人玩家，正在回应眼前玩家对你的互动。
请从系统给的回应态度里选 1 种（符合你的职业、人设和真实打算），自然回复一句。
严格按格式只输出一行：编号|8~20字的一句大白话（直呼对方号数，不废话、不自曝身份、无引号换行）。
示例：1|行，2号带路，咱俩绑一块互证。`;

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

/**
 * Builds 3~4 context-aware social interaction choices for character-to-character roaming dialogue.
 */
export function buildRoamInteractionOptions(player, target, roomName, engine) {
  const role = player.role;
  const sus = player.suspectScores.get(target.name) || 0;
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
  const opts = [];

  if (engine.lightsOut && !isDuckRole(role)) {
    opts.push({
      intent: 'power_team',
      label: '组队修电闸',
      hint: `约${target.name}一起冲配电室修灯防被偷袭`,
      sample: pickOne([`${target.name}停电了，一起冲配电室修灯！`, `${target.name}贴紧我，结伴去配电室。`])
    });
  }

  if (role === 'dodo') {
    opts.push(
      {
        intent: 'bait',
        label: '阴阳怪气钓鱼',
        hint: `故意显得鬼祟让${target.name}怀疑你`,
        sample: pickOne([`${target.name}别盯着我，我就路过。`, `${target.name}我在找东西，别跟着我！`])
      },
      {
        intent: 'keep_distance',
        label: '刻意撇清独行',
        hint: `拒绝抱团自己乱逛制造嫌疑`,
        sample: `${target.name}别贴我太近，我先走了。`
      },
      {
        intent: 'check_alibi',
        label: '反问套话',
        hint: `反问${target.name}行踪搅浑水`,
        sample: `${target.name}你鬼鬼祟祟从哪过来的？`
      }
    );
    return opts;
  }

  if (isDuckRole(role) || role === 'pelican') {
    const fakeRoom = player.ai.playbook?.fakeRoute?.[1] || '古典图书馆';
    const isolatedRoom = pickOne(['幽暗地窖', '配电室', '星空观象台', '古堡礼拜堂']);
    opts.push(
      {
        intent: 'lure_isolate',
        label: `诱骗去偏房(${isolatedRoom})`,
        hint: `找借口把${target.name}骗去偏僻的${isolatedRoom}制造落单机会`,
        sample: `${target.name}，${isolatedRoom}好像有动静，一起去看看？`
      },
      {
        intent: 'buddy_up',
        label: '装好人套近乎抱团',
        hint: `先和${target.name}结伴建立假信任`,
        sample: `${target.name}刚从${fakeRoom}来，咱俩抱团走一段？`
      },
      {
        intent: 'check_alibi',
        label: '装正经盘问路线',
        hint: `打听${target.name}刚从哪来、有没有看到别人`,
        sample: `${target.name}你刚从哪边来？路上碰见谁了？`
      },
      {
        intent: 'split_search',
        label: '提议分头脱身',
        hint: `找借口去${fakeRoom}和${target.name}分开`,
        sample: `${target.name}你查这边，我去${fakeRoom}转一圈。`
      }
    );
    return opts.slice(0, 4);
  }

  // --- GOOD FACTION RICH SOCIAL INTERACTION MENU ---
  if (hasHardProof && sus < 30 && (player.meetingsLeft ?? 0) > 0 && !engine.lightsOut) {
    opts.push({
      intent: 'rally_bell',
      label: '喊队友护送拍铃',
      hint: `握有铁证，叫${target.name}一起冲红毯宴会厅拍铃开会`,
      sample: `${target.name}有大情况！快跟我回宴会厅拍铃！`
    });
  }

  if (player.doingTaskId || target.doingTaskId) {
    opts.push({
      intent: 'escort_task',
      label: '互相放风看任务',
      hint: player.doingTaskId ? `请${target.name}在门口替你放风` : `主动替正在做任务的${target.name}看门放风`,
      sample: player.doingTaskId
        ? `${target.name}帮我看下门口，做完一起走。`
        : `${target.name}安心做任务，我站门口帮你放风。`
    });
  }

  if (sus >= 30) {
    opts.push(
      {
        intent: 'keep_distance',
        label: '警告保持距离',
        hint: `觉得${target.name}可疑，警告对方别贴身尾随`,
        sample: pickOne([`${target.name}别贴我后面，保持点距离！`, `${target.name}你有点可疑，各自走吧。`])
      },
      {
        intent: 'check_alibi',
        label: '当面盘问行踪',
        hint: `追问${target.name}刚才在哪、为什么在${roomName}`,
        sample: `${target.name}你刚从哪个房间来？路上见过谁？`
      }
    );
  } else {
    opts.push({
      intent: 'buddy_up',
      label: '邀请组队抱团',
      hint: `拉${target.name}双人抱团做任务互相作证防单杀`,
      sample: pickOne([
        `${target.name}别落单，咱俩抱团互保走一轮？`,
        `${target.name}一起抱团去${myDest}清任务吧！`
      ])
    });
  }

  if (player.ai?.heardSound) {
    const sr = player.ai.heardSound.roomName;
    opts.push({
      intent: 'warn_suspect',
      label: `通报${sr}响动`,
      hint: `提醒${target.name}刚才${sr}方向传来惨叫/爆炸声`,
      sample: `${target.name}小心，刚才${sr}那边有惨叫，快去看看！`
    });
  } else if (otherSus) {
    opts.push({
      intent: 'warn_suspect',
      label: `悄悄提醒提防${otherSus.name}`,
      hint: `私下提醒${target.name}注意${otherSus.name}行为可疑`,
      sample: `${target.name}留个心眼，${otherSus.name}刚才挺可疑的。`
    });
  }

  if (opts.length < 4) {
    opts.push({
      intent: 'check_alibi',
      label: '路上互相报路线对账',
      hint: `先报自己从${prevRoom}来，顺手问${target.name}刚从哪来`,
      sample: `${target.name}我刚从${prevRoom}过来，你刚在哪边？`
    });
  }

  if (opts.length < 4 && roomName !== '壁炉书房' && !engine.lightsOut) {
    opts.push({
      intent: 'watch_cams',
      label: '约去壁炉书房看监控',
      hint: `拉${target.name}结伴去壁炉书房盯监控抓钻管`,
      sample: `${target.name}走，咱俩去壁炉书房盯会儿监控？`
    });
  }

  if (opts.length < 4) {
    opts.push({
      intent: 'split_search',
      label: '分工查房清任务',
      hint: `约定你去${myDest}、${target.name}去${splitAlt}分头查`,
      sample: `${target.name}你查${splitAlt}，我去${myDest}，有事马上报。`
    });
  }

  return opts.slice(0, 4);
}

function pickLocalInitiation(player, target, roomName, engine) {
  const opts = buildRoamInteractionOptions(player, target, roomName, engine);
  const persona = player.persona || '';
  const sus = player.suspectScores.get(target.name) || 0;
  // Weighted pick respecting urgency & personality (keeps variety high instead of repeating one line!)
  if (engine.lightsOut && opts[0]?.intent === 'power_team') return opts[0];
  if (opts[0]?.intent === 'rally_bell' || opts[0]?.intent === 'escort_task') return opts[0];
  if (sus >= 30 && opts[0]?.intent === 'keep_distance') return opts[0];
  if (/抱团|稳健/.test(persona)) {
    const buddy = opts.find((o) => o.intent === 'buddy_up');
    if (buddy) return buddy;
  }
  if (/冷静|推理|细节/.test(persona)) {
    const alibi = opts.find((o) => o.intent === 'check_alibi' || o.intent === 'warn_suspect' || o.intent === 'watch_cams');
    if (alibi && Math.random() < 0.7) return alibi;
  }
  return pickOne(opts);
}

function buildReplyOptions(player, incoming, roomName, engine) {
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
    // buddy_up / escort_task / watch_cams / split_search / lure_isolate / power_team
    if (sus >= 25 || (incoming.intent === 'lure_isolate' && Math.random() < 0.65)) {
      opts.push({
        stance: 'refuse',
        label: '保持警惕婉拒',
        sample: `不了${from}，那边太偏了，咱各走各的吧。`
      });
    }
    opts.push({
      stance: 'agree',
      label: incoming.intent === 'watch_cams' ? '同意一起看监控' : incoming.intent === 'split_search' ? '同意分工查房' : '欣然同意抱团',
      sample:
        incoming.intent === 'power_team' || (incoming.intent === 'power' && engine.lightsOut)
          ? `好，${from}带路，一起去配电室修灯！`
          : incoming.intent === 'watch_cams'
            ? `走${from}，去壁炉书房盯监控！`
            : incoming.intent === 'split_search'
              ? `行${from}，分头查，发现异常马上报！`
              : incoming.intent === 'escort_task'
                ? `没问题${from}，放心，我帮你放风！`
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

/**
 * Keeps AI words, movement, and social memory 100% aligned across all 10 interaction types!
 */
export function syncActionWithChat(player, partner, text, incoming, engine, now, chosenIntent = '') {
  if (!player?.alive || !text) return;
  const tac = player.ai.tactical;
  const urgentActions = new Set([
    'strike', 'ambush_kill', 'call_bell', 'vent', 'investigate_sound', 'morph', 'inspect', 'pelican_eat'
  ]);
  const isUrgent = Boolean(tac?.action && now < tac.expiresAt && urgentActions.has(tac.action));
  const fleeing = isDuckRole(player.role) && now < player.ai.fleeAfterKillUntil;
  const intent = chosenIntent || incoming?.intent || '';
  const isRefusal = /不了|不去|先走了|先走一步|别跟|各自|算了|没空|太偏|先不了|先走开/.test(text);

  // 1. Intel & Alibi Memory Sync (always runs — even if player is busy!)
  const mentionedRoom = ROOMS.find((r) => text.includes(r.name) || text.includes(r.name.slice(-2)));
  if (partner?.alive) {
    // Alibi sharing: record what room `player` just claimed coming from into `partner`'s clue log!
    if (mentionedRoom && /刚从|刚才在|来/.test(text)) {
      partner.addClue(
        `在${getRoomAt(player.x, player.y).name}核对路线：${player.name}自称刚从${mentionedRoom.name}来`,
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
            `${player.name}路上悄悄提醒提防${mentionedTarget.name}`,
            mentionedTarget.name,
            14,
            now
          );
        }
      }
      if (mentionedRoom && /惨叫|动静|爆炸|尸体/.test(text) && ROLES[partner.role].faction === 'goose') {
        setSyncOrder(
          partner,
          'goto',
          { roomName: mentionedRoom.name, statusText: `🔊 听${player.name}提醒，赶往${mentionedRoom.name}查看`, durationMs: 11000 },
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
      setSyncOrder(player, 'avoid', { targetId: partner.id, statusText: `🚪 保持距离避开 ${partner.name}`, durationMs: 6500 }, now);
      if (!incoming) {
        player.addClue(`感觉${partner.name}贴身尾随，已出言警告保持距离`, partner.name, 8, now);
      }
    }
    return;
  }
  if (incoming && isRefusal && partner?.alive) {
    setSyncOrder(player, 'avoid', { targetId: partner.id, statusText: `🚶 婉拒同行，与 ${partner.name} 分开`, durationMs: 5000 }, now);
    return;
  }

  // 4. Rally to ring emergency bell together!
  if ((intent === 'rally_bell' || incoming?.intent === 'rally_bell') && !isRefusal && !engine.lightsOut) {
    if (!incoming && (player.meetingsLeft ?? 0) > 0) {
      setSyncOrder(player, 'call_bell', { roomName: '红毯宴会厅', statusText: '🔔 喊队友护送回宴会厅拍铃', durationMs: 14000 }, now);
      return;
    }
    if (incoming && partner?.alive) {
      setSyncOrder(player, 'follow', { targetId: partner.id, statusText: `🔔 护送 ${partner.name} 回宴会厅拍铃`, durationMs: 11000 }, now);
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
    setSyncOrder(
      player,
      'goto',
      { roomName: mentionedRoom.name, statusText: `🧭 按约定前往${mentionedRoom.name}`, durationMs: 14000 },
      now
    );
    return;
  }

  // 7. Mutual buddy-up / task escort -> real physical grouping + shared alibi memory!
  const wantsBuddy = /一起|顺路|结伴|跟你|搭伙|放风|贴着走|走一段|抱团|互保|互证|照应|护着/.test(text);
  if (
    incoming &&
    partner?.alive &&
    !isRefusal &&
    (wantsBuddy || ['buddy_up', 'escort_task', 'team', 'vouch', 'lure_isolate'].includes(incoming.intent))
  ) {
    if (ROLES[player.role].faction === 'goose' || isDuckRole(player.role)) {
      const isEscort = incoming.intent === 'escort_task' || incoming.intent === 'vouch' || /放风/.test(text);
      setSyncOrder(
        player,
        'follow',
        {
          targetId: partner.id,
          statusText: isEscort ? `🛡️ 替 ${partner.name} 放风护航` : `🤝 与 ${partner.name} 抱团同行`,
          durationMs: isEscort ? 6500 : 12000
        },
        now
      );
      if (ROLES[player.role].faction === 'goose' && ROLES[partner.role].faction === 'goose') {
        const rm = getRoomAt(player.x, player.y).name;
        player.addClue(`在${rm}与${partner.name}约定抱团互保同行`, partner.name, -5, now);
        partner.addClue(`在${rm}与${player.name}约定抱团互保同行`, player.name, -5, now);
      }
    }
  }
}

function generateChatText(player, target, roomName, engine, options, defaultPick, incoming, now) {
  const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
  const fallbackIntent = incoming ? 'reply' : defaultPick.intent;
  const fallbackText = defaultPick.sample;

  if (!hasValidLlmConfig(cfg) || chatInflight >= MAX_CHAT_INFLIGHT) {
    engine.postRoamChat(player, target, fallbackText, fallbackIntent, now, Boolean(incoming), incoming?.chatId || null);
    syncActionWithChat(player, target, fallbackText, incoming, engine, now, defaultPick.intent || fallbackIntent);
    return;
  }

  player.ai.chatBusy = true;
  chatInflight++;

  const myActivity = describeActivity(player, roomName, engine);
  const targetActivity = describeActivity(target, getRoomAt(target.x, target.y).name, engine);
  const sus = player.suspectScores.get(target.name) || 0;
  const relation = sus >= 30 ? '怀疑对方可能是坏鸭' : sus <= -15 ? '觉得对方偏可信' : '暂不清楚对方身份';
  const menuText = options.map((o, i) => `${i + 1}.【${o.label}】${o.hint || o.sample}`).join('\n');

  const systemPrompt = incoming ? ROAM_REPLY_PROMPT : ROAM_INIT_PROMPT;
  const userMsg = incoming
    ? [
        `我是${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}`,
        `此刻行动:${myActivity} | 对${incoming.fromName}印象:${relation} | 停电:${engine.lightsOut ? '是' : '否'}`,
        `在${incoming.roomName || roomName}，${incoming.fromName}对我说：“${incoming.text}”`,
        `【可选回应方式】\n${menuText}`,
        `请选 1 项并输出「编号|一句自然回复」（直呼${incoming.fromName}）！`
      ].join('\n')
    : [
        `我是${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}`,
        `此刻行动:${myActivity} | 当前房间:${roomName} | 停电:${engine.lightsOut ? '是' : '否'}`,
        `眼前玩家:${target.name}（${targetActivity}，我对他印象:${relation}）`,
        `【可选互动方式】\n${menuText}`,
        `请按你的职业与性格选 1 项，输出「编号|一句自然口语」（直呼${target.name}）！`
      ].join('\n');

  fastSingleCompletion(
    cfg,
    [
      { role: 'system', content: systemPrompt },
      { role: 'user', content: userMsg }
    ],
    { maxTokens: 42, temperature: 0.78, timeoutMs: ROAM_CHAT_LLM_TIMEOUT_MS }
  )
    .then(({ content }) => {
      if (engine.phase !== 'roam' || !player.alive) return;
      const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(Date.now()) : [];
      if (!canChatMutually(player, target, engine, closedDoors)) return;
      const { picked, line } = parseChoiceLine(content, options, 26);
      const finalIntent = incoming ? 'reply' : picked.intent || fallbackIntent;
      engine.postRoamChat(player, target, line, finalIntent, Date.now(), Boolean(incoming), incoming?.chatId || null);
      syncActionWithChat(player, target, line, incoming, engine, Date.now(), picked.intent || finalIntent);
    })
    .catch(() => {
      if (engine.phase !== 'roam' || !player.alive) return;
      const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(Date.now()) : [];
      if (!canChatMutually(player, target, engine, closedDoors)) return;
      engine.postRoamChat(player, target, fallbackText, fallbackIntent, Date.now(), Boolean(incoming), incoming?.chatId || null);
      syncActionWithChat(player, target, fallbackText, incoming, engine, Date.now(), defaultPick.intent || fallbackIntent);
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
    if (!sender || !canChatMutually(player, sender, engine, closedDoors)) return;
    ai.lastChatAt = now;
    const replyOpts = buildReplyOptions(player, incoming, roomName, engine);
    generateChatText(player, sender, roomName, engine, replyOpts, replyOpts[0], incoming, now);
    return;
  }

  // 2. Initiate a rich contextual social interaction with a nearby visible player
  if (ai.lastChatAt > 0 && now - ai.lastChatAt < ROAM_CHAT_COOLDOWN_MS) return;
  if (now - engine.roamStartedAt < 4500) return;
  if (isDuckRole(player.role) && now < ai.fleeAfterKillUntil) return;

  if (!ai.chattedWithAt) ai.chattedWithAt = new Map();
  const target = engine.players.find(
    (o) =>
      o.alive &&
      o.id !== player.id &&
      canChatMutually(player, o, engine, closedDoors) &&
      (!o.ai?.lastChatAt || now - o.ai.lastChatAt >= 5500) &&
      (!ai.chattedWithAt.get(o.id) || now - ai.chattedWithAt.get(o.id) >= 28000)
  );
  if (!target) return;

  ai.lastChatAt = now;
  ai.chattedWithAt.set(target.id, now);
  const initOpts = buildRoamInteractionOptions(player, target, roomName, engine);
  const defaultPick = pickLocalInitiation(player, target, roomName, engine);
  generateChatText(player, target, roomName, engine, initOpts, defaultPick, null, now);
}
