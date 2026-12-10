import { getRoomAt, ROOMS, TASKS, VENTS } from '../shared/manorMap.js';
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
  配电室: ['配电室', '电房'],
  古董茶室: ['古董茶室', '茶室']
};

export const ROOM_NEIGHBORS = {
  星空观象台: ['肖像画廊', '古董茶室'],
  古典图书馆: ['肖像画廊', '红毯宴会厅', '庄园厨房'],
  庄园厨房: ['古典图书馆', '雪茄会客厅', '玻璃花房'],
  玻璃花房: ['庄园厨房', '雪茄会客厅', '古堡礼拜堂'],
  肖像画廊: ['星空观象台', '古董茶室', '古典图书馆', '红毯宴会厅', '壁炉书房', '月光后花园'],
  红毯宴会厅: ['古典图书馆', '肖像画廊', '雪茄会客厅', '月光后花园', '幽暗地窖'],
  雪茄会客厅: ['庄园厨房', '红毯宴会厅', '玻璃花房', '幽暗地窖'],
  古堡礼拜堂: ['玻璃花房', '配电室'],
  壁炉书房: ['古董茶室', '肖像画廊', '月光后花园'],
  月光后花园: ['肖像画廊', '壁炉书房', '红毯宴会厅', '幽暗地窖'],
  幽暗地窖: ['红毯宴会厅', '雪茄会客厅', '月光后花园', '配电室'],
  配电室: ['古堡礼拜堂', '幽暗地窖'],
  古董茶室: ['星空观象台', '肖像画廊', '壁炉书房']
};

/**
 * Generates a private role playbook at the start of every roam round:
 * - Duck: pre-plans a coherent fake alibi route so it doesn't stutter at Round Table.
 * - Sheriff: stays stealthy early until holding hard proof or endgame.
 * - Dodo: chooses a subtle bait room to claim/linger around (no cheesy giveaways!).
 */
/**
 * Maps free-text personality description into concrete behavioral modifiers used during roam,
 * partnering, promise keeping, and tactical risk decisions.
 */
export function getPersonaTraits(player) {
  const txt = String(player?.persona || '');
  return {
    cautious: /冷静|谨慎|稳健|沉稳|保守|逻辑|耐心|小心|理性/.test(txt),
    loyal: /温和|可靠|抱团|守约|仗义|善良|老实|信任|守护|重诺/.test(txt),
    bluffer: /戏精|诈|带节奏|犀利|张扬|挑拨|激进|大胆|直爽/.test(txt)
  };
}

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
    const mateAlreadyBluffing = engine.players.some(
      (p) => p.id !== player.id && p.alive && isDuckRole(p.role) && p.ai?.playbook?.deceptionStyle === 'fake_detective'
    );
    const roll = Math.random();
    let deceptionStyle = 'steady_alibi';
    const detectiveEnabled = engine.enableSpecialRoles && (!engine.enabledRoles || engine.enabledRoles.detective);
    if (detectiveEnabled && !mateAlreadyBluffing && roll < 0.45) {
      deceptionStyle = 'fake_detective';
    } else if (roll < 0.8) {
      deceptionStyle = 'frame_sighting';
    }
    const deceptionHint =
      deceptionStyle === 'fake_detective'
        ? '适机主动悍跳侦探（发假查杀抗推好人或发假金水保队友，撞真侦探就反咬对方假跳）'
        : deceptionStyle === 'frame_sighting'
          ? '主动编造合情理的假目击泼脏水（声称在案发周边见过某活人好人鬼祟逃离）'
          : '低调九真一假圆谎，顺着队友口径帮腔或关键时刻倒钩洗白';
    ai.playbook = {
      type: 'duck_alibi',
      deceptionStyle,
      fakeRoute: [startRoom, hop1, hop2],
      summary: `潜伏暗杀、避目击出手${extra}`,
      meetingSummary: `采用“九真一假”圆谎：凡是曾和活人碰面过的房间绝不否认（否则必穿帮！），只藏掉行凶/钻管环节并用时间差解释；本轮诈术倾向：${deceptionHint}；双狼局严禁撞车抢同一身份或分票！`
    };
    return;
  }

  if (player.role === 'pelican') {
    const startRoom = '红毯宴会厅';
    const hop1List = ROOM_NEIGHBORS[startRoom];
    const hop1 = hop1List[Math.floor(Math.random() * hop1List.length)];
    const hop2List = (ROOM_NEIGHBORS[hop1] || []).filter((r) => r !== startRoom);
    const hop2 = hop2List[Math.floor(Math.random() * hop2List.length)] || '月光后花园';
    const deceptionStyle = Math.random() < 0.5 ? 'frame_sighting' : 'false_trust';
    ai.playbook = {
      type: 'pelican_hunt',
      deceptionStyle,
      fakeRoute: [startRoom, hop1, hop2],
      summary: '中立鹈鹕：专找落单者整只吞进肚子，避开警长和坏鸭活到吞光全场独赢',
      meetingSummary: `圆桌伪装成普通好人，按路线（${startRoom}→${hop1}→${hop2}）自然发言；可主动放烟雾弹（编合理假目击泼脏水给带队者，或假保无威胁好人骗信任）挑拨好人与坏鸭互咬；绝对不提吞人、肚子里有人或盯落单！`
    };
    return;
  }

  if (player.role === 'detective') {
    ai.playbook = {
      type: 'detective_inspect',
      summary: '侦探：趁漫游贴近可疑者查验血手印；若本轮尚未验人，圆桌绝不编造查验结果'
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

  if (player.role === 'canadian') {
    ai.playbook = {
      type: 'canadian_trap',
      summary: '加拿大：谁刀/炸/吞我都会1秒自动自爆！可向信任搭档暗报身份，活着时也能一眼识破呆呆鸟装自爆'
    };
    return;
  }

  if (player.role === 'dodo') {
    const baitRooms = ['庄园厨房', '幽暗地窖', '古典图书馆', '配电室'];
    const baitRoom = baitRooms[Math.floor(Math.random() * baitRooms.length)];
    const dodoReportBluff = Math.random() < 0.6;
    ai.playbook = {
      type: 'dodo_subtle_bait',
      baitRoom,
      dodoReportBluff,
      summary: dodoReportBluff
        ? `高级钓鱼剧本：主动找尸体抢报装作“刀中加拿大被迫自动报警”骗票`
        : `高级钓鱼剧本：故意在${baitRoom}附近晃悠并报轻微矛盾路线骗票`
    };
    return;
  }

  ai.playbook = {
    type: 'goose_detective',
    summary: '记清每人走过的房间与动向，听声找尸体并在圆桌抓路线矛盾'
  };
}

/**
 * Clause-level accusation extractor: only flags a candidate when the SAME clause directly
 * connects that candidate to an accusation or vote (prevents "礼拜堂见4号，投1号" blaming 4号!).
 */
export function extractAccusedTargets(text, candidateNames) {
  const clauses = assertedClauses(text);
  const hits = new Map();
  for (const clause of clauses) {
    if (!clause.trim()) continue;
    for (const name of candidateNames) {
      if (!clause.includes(name)) continue;
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (
        new RegExp(
          `(?:别|不要|先不|暂不|不)(?:归票|投|出)(?:给)?${esc}|(?:两个|双|假冒|冒充|顶着)${esc}|假${esc}|${esc}[^，。！？]{0,10}(?:不是凶手|清白|无血迹|可信|作证|互证|互保|救出|脱险|跟我一起|一起赶到|一起走)`
        ).test(clause)
      ) {
        continue;
      }
      // Never mistake a witness/detective/reporter citing someone else's crime for the accused culprit
      // (e.g. "3号上轮就被7号目击吞人", "7号亲眼见3号吞人", "5号验出3号血手印").
      if (
        new RegExp(
          `被${esc}(?:目击|亲眼|看见|看到|撞见|抓到?|拍到|查杀|验出|指认|指出)|${esc}(?:上轮|这轮|刚才|当时|也|刚|就|还|曾)?(?:亲眼(?:见|看到?)?|目击|看见|看到|撞见|拍到|验出|查杀|指认|指出|指控|怀疑|说|称)[^，。！？]{0,4}(?:\\d+号|他|你|我|有人|吞|刀|杀|钻|变身)`
        ).test(clause)
      ) {
        continue;
      }
      const strong = new RegExp(
        `${esc}[^，。！？]{0,12}(?:钻(?:地下)?密道|当面刀|一刀杀|刀人|刀了|吞掉了?|吞人|当面变身|现出真身|是坏鸭|是狼|是鹈鹕|血手印|报假路线|假做任务|纯属编|撒谎)|(?:铁证|铁票出|查杀|验出)[^，。！？]{0,10}${esc}`
      ).test(clause);
      const normal =
        strong ||
        new RegExp(
          `(?:归票|投|出|踩|冲)(?:给|掉)?${esc}|${esc}[^，。！？]{0,8}(?:可疑|嫌疑|最像|偏狼|像鹈鹕|没抱团|先交代|交代动线|带头推|抗推|逃不掉)`
        ).test(clause);
      if (normal) {
        const retaliatory = /别乱泼脏水|反手投|反投|急着踩我/.test(text);
        const weight = strong ? 48 : retaliatory ? 16 : 22;
        hits.set(name, Math.max(hits.get(name) || 0, weight));
      }
    }
  }
  return hits;
}

function defendsSeat(text, name) {
  const support = new RegExp(`(?:别投|不要投|别出|偏保|力保|保|信)\\s*${name}|${name}\\s*(?:偏保|是好人|清白|可信|能作证|跟我一起)`);
  return assertedClauses(text).some((clause) => support.test(clause));
}

// Keep the question mark and the qualifying words attached to the claim they modify.
export function assertedClauses(text) {
  const sentences = String(text || '').match(/[^。！？!?;\n；]+[！？!?]?/g) || [];
  const uncertain = /[？?]|[吗么][！!]?$|有没有|是不是|是否|谁看见|没人|没有人|没(?:有)?(?:亲眼|亲耳)?(?:看|见|听|刀|杀)|不确定|并非|并未|不是说|不是\s*\d+号|听说|据说|传言|有人说|可能|也许|好像|怀疑是|我猜|如果|假如/;
  return sentences.flatMap(sentence => {
    const clauses = sentence.split(/[，,]/);
    if (!uncertain.test(sentence)) return clauses;
    if (/如果|假如/.test(sentence)) return [];
    // A qualified report can still end with a separate, explicit ballot.
    return clauses.slice(1).filter(c => /^\s*我(?:这轮)?(?:投|出)\s*\d+号[！!]?$/.test(c));
  });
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

      const clauses = assertedClauses(t.text);
      for (const name of allNames) {
        if (name === t.speakerName || !t.text.includes(name)) continue;
        // Cross-check with cast vote: if speaker explicitly voted for someone ELSE, they were NOT hard-accusing `name`!
        if (votedTargetName && votedTargetName !== name) continue;
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        // Exclude co-witness / agreement / vouch mentions like "8号说的我作证", "跟8号投1号", "8号在场能作证", "8号清白"
        const isCoWitnessOrVouch = new RegExp(
          `(?:跟|同|信|保)${esc}|${esc}(?:说的|作证|能作证|都在场|在场|清白|可信|能证明|无血)`
        ).test(t.text);
        if (isCoWitnessOrVouch) continue;
        // Evaluate clause-by-clause and strictly exclude passive victims ("8号被吞蹦出属实", "4号被刀", "3号遇害")!
        const isDirectedAccuse = clauses.some((clause) => {
          if (!clause.includes(name)) return false;
          if (new RegExp(`${esc}(?:被|遭|倒|死|遇害|尸体|从[^，。！？]{0,6}肚子)`).test(clause)) return false;
          if (new RegExp(`${esc}[^，。！？]{0,6}(?:无血|清白|没杀|蹦出|救出来)`).test(clause)) return false;
          if (new RegExp(`(?:先听|请|问)${esc}`).test(clause)) return false;
          return (
            new RegExp(`(?:投|出|踩|挂|指认|抓到|验出|查出|怀疑|锁定)${esc}`).test(clause) ||
            new RegExp(
              `${esc}(?!被|遭)[^，。！？]{0,10}(?:钻|当面刀|刀了|刀死|杀了|密道|管道|铁狼|坏鸭|凶手|血手印|带血|撒谎|隐瞒|吞了|吞掉|自爆)`
            ).test(clause)
          );
        });
        if (isDirectedAccuse) {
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

  const ejectedVictim = ejectResult?.ejected ? ejectResult.victimName : '';
  const ejectedPushers = ejectedVictim
    ? [
        ...new Set(
          transcript
            .filter(
              (t) =>
                t.speakerName !== ejectedVictim &&
                extractAccusedTargets(t.text, [ejectedVictim]).has(ejectedVictim)
            )
            .map((t) => t.speakerName)
        )
      ]
    : [];

  engine.meetingHistory.push({
    round,
    caseInfo,
    highlights: highlights.slice(0, 6),
    hardAccusations,
    voteSummary: voteSummary || '无投票',
    outcome,
    ejectedVictim,
    ejectedPushers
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

    const accusers = ejectedPushers;
    const defenders = new Set();
    for (const t of transcript) {
      if (!t.text.includes(victimName)) continue;
      if (defendsSeat(t.text, victimName)) defenders.add(t.speakerName);
    }

    for (const p of engine.players) {
      if (!p.alive) continue;
      if (!p.ai.roundMemory) p.ai.roundMemory = [];

      p.ai.provenEjectedName = p.hardClues?.some((c) => c.target === victimName && c.score >= 65) ? victimName : '';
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

  // Cross-round personal relationship & credibility updates from this meeting's votes, vouches, accusations, and caught lies!
  const voteBreakdown = ejectResult?.voteBreakdown || [];
  for (const p of engine.players) {
    if (!p.alive) continue;
    if (!p.ai.relationScores) p.ai.relationScores = new Map();
    if (typeof p.ai.credibility !== 'number') p.ai.credibility = 0;

    // 1. Anyone who voted for me loses my trust next round
    for (const vb of voteBreakdown) {
      if (vb.voterName && vb.voterName !== p.name && vb.targetName === p.name) {
        p.ai.relationScores.set(vb.voterName, (p.ai.relationScores.get(vb.voterName) || 0) - 24);
      }
    }
    // 2. Transcript vouches (+) vs direct accusations (-) against me
    for (const t of transcript) {
      if (t.speakerName === p.name || !t.text.includes(p.name)) continue;
      if (defendsSeat(t.text, p.name)) {
        p.ai.relationScores.set(t.speakerName, (p.ai.relationScores.get(t.speakerName) || 0) + 16);
      } else if (extractAccusedTargets(t.text, [p.name]).has(p.name)) {
        p.ai.relationScores.set(t.speakerName, (p.ai.relationScores.get(t.speakerName) || 0) - 16);
      }
    }
    // 3. Anyone caught contradicting this player's sightings loses public credibility next round!
    const caught = detectTranscriptContradictions(p, engine);
    for (const c of caught) {
      const liar = engine.players.find((pl) => pl.name === c.targetName);
      if (liar) {
        liar.ai.credibility = (liar.ai.credibility || 0) - 20;
      }
      p.ai.relationScores.set(c.targetName, (p.ai.relationScores.get(c.targetName) || 0) - 20);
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
 * Fair 1st-person witness check before a Duck or Pelican strikes:
 * Killer ONLY sees bystanders within its OWN direct sightline (no doorway wallhack margin,
 * no seeing around corners, and no telepathic knowledge of who is watching remote CCTV).
 */
export function getKillWitnesses(killer, target, engine, now = Date.now()) {
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const gooseRange = engine.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;
  const witnesses = [];

  for (const w of engine.players) {
    if (!w.alive || w.swallowedBy || w.id === killer.id || w.id === target.id) continue;
    if (isDuckRole(killer.role) && isDuckRole(w.role)) continue;
    // Killer cannot know about someone hidden behind a wall/corner outside killer's own vision
    if (!canPlayerSeePoint(killer, w.x, w.y, engine.lightsOut, closedDoors)) continue;

    const seeTarget =
      dist2D(w.x, w.y, target.x, target.y) <= gooseRange &&
      isSegmentClear(w.x, w.y, target.x, target.y, 0, false, closedDoors);
    const seeKiller =
      dist2D(w.x, w.y, killer.x, killer.y) <= gooseRange &&
      isSegmentClear(w.x, w.y, killer.x, killer.y, 0, false, closedDoors);

    if (seeTarget || seeKiller) {
      witnesses.push(w);
    }
  }
  return witnesses;
}

/**
 * Returns true ONLY if this kill wins the game outright OR has zero visible witnesses in killer's sight.
 */
export function isSafeDuckKill(killer, target, engine, now = Date.now()) {
  if (!isDuckRole(killer.role)) return true;
  const aliveDucks = engine.players.filter((p) => p.alive && !p.swallowedBy && isDuckRole(p.role)).length;
  const remainingOthers = engine.players.filter(
    (p) => p.alive && !p.swallowedBy && !isDuckRole(p.role) && p.id !== target.id
  );
  // No hidden-role wallhack: only treat a survivor as armed if killer already recorded hard evidence on them
  const knownCombatCounter = remainingOthers.some((p) =>
    (killer.hardClues || []).some((c) => c.target === p.name)
  );
  const winsImmediately =
    aliveDucks > remainingOthers.length ||
    (aliveDucks >= remainingOthers.length && !(aliveDucks === remainingOthers.length && knownCombatCounter));
  if (winsImmediately) return true;

  const witnesses = getKillWitnesses(killer, target, engine, now);
  if (witnesses.length === 0) return true;

  // Smart Morphling framing kill: while wearing another LIVING player's face (>= 4.5s left),
  // killing a DIFFERENT victim in front of 1-2 bystanders (none of whom is the mimicked player!)
  // cleanly frames the mimicked innocent at the Round Table!
  if (
    killer.role === 'morphling' &&
    killer.morph &&
    killer.morph.expiresAt - now >= 4500 &&
    target.id !== killer.morph.targetId &&
    witnesses.length <= 2 &&
    !witnesses.some((w) => w.id === killer.morph.targetId)
  ) {
    return true;
  }
  return false;
}

/**
 * Fair 1st-person stealth check before Morphling transforms (or checks demorph risk):
 * Returns true ONLY when zero living non-Duck bystanders in Morphling's sight can see the Morphling!
 */
export function isMorphSpotSafe(player, engine, now = Date.now()) {
  if (!player?.alive || player.swallowedBy) return false;
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const gooseRange = engine.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;
  for (const w of engine.players) {
    if (!w.alive || w.swallowedBy || w.id === player.id || isDuckRole(w.role)) continue;
    if (!canPlayerSeePoint(player, w.x, w.y, engine.lightsOut, closedDoors)) continue;
    if (
      dist2D(w.x, w.y, player.x, player.y) <= gooseRange &&
      isSegmentClear(w.x, w.y, player.x, player.y, 0, false, closedDoors)
    ) {
      return false;
    }
  }
  return true;
}

/**
 * Fair 1st-person vent safety check:
 * Duck only checks visible bystanders around the ENTRY vent in its own sightline.
 * It cannot see through the pipe to the exit vent or know who is watching remote CCTV!
 */
export function isSafeDuckVent(player, vent, engine, now = Date.now()) {
  if (!isDuckRole(player.role) || !vent) return false;
  const closedDoors = engine.getClosedDoors ? engine.getClosedDoors(now) : [];
  const gooseRange = engine.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS;

  for (const w of engine.players) {
    if (!w.alive || w.swallowedBy || w.id === player.id || isDuckRole(w.role)) continue;
    if (!canPlayerSeePoint(player, w.x, w.y, engine.lightsOut, closedDoors)) continue;
    const seeEntry =
      (dist2D(w.x, w.y, vent.x, vent.y) <= gooseRange &&
        isSegmentClear(w.x, w.y, vent.x, vent.y, 0, false, closedDoors)) ||
      (dist2D(w.x, w.y, player.x, player.y) <= gooseRange &&
        isSegmentClear(w.x, w.y, player.x, player.y, 0, false, closedDoors));
    if (seeEntry) return false;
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
  const curRound = engine.meeting?.round || engine.roundNumber || 1;
  const priorDead = (engine.players || []).filter(
    (p) => !p.alive && p.diedRound > 0 && p.diedRound < curRound
  );
  const morphEnabled = Boolean(
    engine?.enableSpecialRoles && (!engine.enabledRoles || engine.enabledRoles.morphling !== false)
  );

  for (const entry of transcript) {
    if (entry.speakerId === player.id) continue;

    // 1. Catch impossible claims of meeting someone who was already dead in a PRIOR round!
    if (priorDead.length) {
      const clauses = assertedClauses(entry.text);
      let caughtDeadLie = false;
      for (const deadObj of priorDead) {
        if (!entry.text.includes(deadObj.name)) continue;
        const esc = deadObj.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const claimLiveMeetRe = new RegExp(
          `(?:撞见|见到|见过|碰见|碰到|遇到|遇上|看见|看到|一起|同场|同行)[^，。！？]{0,6}${esc}|${esc}[^，。！？]{0,6}(?:打(?:了个)?照面|同场|同行|一起走|也在)`
        );
        const badClause = clauses.find(
          (c) =>
            c.includes(deadObj.name) &&
            !/上轮|上一轮|前轮|之前|第一轮|第\d+轮|已死|已经死|阵亡|出局|尸体|倒地|变形鸭|顶脸|假冒/.test(c) &&
            claimLiveMeetRe.test(c)
        );
        if (badClause) {
          contradictions.push({
            targetName: entry.speakerName,
            claimedRooms: [],
            seenRoom: '',
            sec: 1,
            text: morphEnabled
              ? `${entry.speakerName}刚才说本轮撞见了${deadObj.name}，但${deadObj.name}早在第${deadObj.diedRound}轮就已出局（除非变形鸭顶脸，否则纯属编造）`
              : `${entry.speakerName}刚才说本轮撞见了${deadObj.name}，但${deadObj.name}早在第${deadObj.diedRound}轮就已阵亡出局，纯属编造`
          });
          caughtDeadLie = true;
          break;
        }
      }
      if (caughtDeadLie) continue;
    }

    // Never accuse a known-mimicked innocent of route lies — our sighting elsewhere could be a Morphling clone!
    if (player.ai.spottedFakeOf?.has(entry.speakerName)) continue;

    // ONLY check route contradictions when the speaker actually makes a route/whereabouts claim!
    // Eyewitness crime callouts ("我亲眼看见7号在书房吞了4号") or sighting reports ("我在宴会厅见过他")
    // only mention the incident room and MUST NOT be misread as the speaker's entire round route!
    const hasRouteClaim =
      /我(?:这轮|刚才|刚刚|全程|一直|只)?(?:走|路线|去过|一直在|只在|都在|待在|停在)|我(?:这轮|刚才|刚刚|全程|一直|只)?在[^，。！？\s]{1,12}(?:做任务|清任务|修灯)|→/.test(
        entry.text
      );
    if (!hasRouteClaim) continue;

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
    const strongClaim = /一直|全程|只在|从没去|没去过/.test(entry.text);
    const sightingAgeMs = now - recentSighting.at;
    const arrowHops = (entry.text.match(/→/g) || []).length;

    // For non-exclusive 4-room route recaps ("A→B→A→C", arrowHops >= 3), older sightings (>20s) can legitimately scroll off the 4-room window.
    if (
      !claimedSeenRoom &&
      (strongClaim || (!adjacentToClaimed && (arrowHops < 3 || sightingAgeMs <= 20000)))
    ) {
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
