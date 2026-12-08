import {
  FAST_VOTE_TIMEOUT_MS,
  isDuckRole,
  MEETING_SPEECH_TIMEOUT_MS,
  ROLES
} from '../shared/protocol.js';
import { assertedClauses, buildPriorRoundsSummary, detectTranscriptContradictions } from './aiMemory.js';
import {
  fastSingleCompletion,
  hasValidLlmConfig,
  streamChatCompletion
} from './fastLlm.js';

const SPEECH_BASE_RULES = `你是《AI娘庄园·推理对决》圆桌会议里的真人开黑玩家，说话松弛自然、有自己的脾气和节奏，不像机器人背笔录。

【自主博弈心法】
发言前先在心声里独立算三笔账：① 离本阵营胜利还差什么（票型/刀次/轮次）；② 信息差在哪（我知道什么别人不知道、别人以为我是谁）；③ 怎样借本局规则让对手犯错。绝不套固定剧本，允许在规则内自创任意高阶打法（如藏身份钓狼、反串试探、倒钩做身份、借刀转移焦点、干脆过麦观察等）。

【真人自由发言与规则底线】
1. 想说啥说啥、长短随心（6~75字）：**不必像报菜名一样每轮都背完整路线！** 可以只挑最关键的一点说、只反问某人一句、附和/吐槽、藏话试探，没线索或不想暴露时也可以直接简短过麦（如“没见着人，先过了听后面盘”）。只有需要自证、对时间线或被质疑时再提关键位置。
2. 紧扣真实与规则：若主动提地点/碰面对象需自洽，不报精确秒数，也不编造不存在的“系统提示音”；引用未发言玩家的信息需注明“路上闲聊提过”；总任务条每满4项才跳，勿靠进度条判假任务。
3. 直呼号数（如“2号”），别含糊用“你/他”或夹杂英文；严禁点名或喊投【已阵亡/出局】的死人。
4. 不盲信单边指认（验血/目击等）；有【教练绝密耳麦密令】最高优先级执行，绝不提“教练”。`;

const SPEECH_OUTPUT_FORMAT = `严格按两行输出（不要JSON、不要星号）：
心声：14-36字战略盘算（会存入你的跨轮私人笔记，下轮跑图与开会继续沿用）
发言：6-75字真人开黑口语（聊重点、反问、附和、藏话或直接简短过麦皆可，别机械背路线）`;

const VOTE_BASE_RULES = `你是《AI娘庄园》圆桌投票决策器。看完发言冷静定票：
1. 有【教练绝密耳麦密令】明确点名投几号或别投几号，最高优先级遵从！
2. 好人握有🚨【亲眼目睹铁证】且凶手存活，必须投该凶手；严禁投已出局者。
3. 言行一致：刚才发言已明确归票某人，除非后续铁证反转，坚持投该人。
4. 听到单边指认或互咬不盲信先发言者，结合路线自洽度、证人与前轮票型判断；若本轮为混刀案，好人只在案发现场嫌疑人里投或投 skip。
5. 坏鸭绝不误投未暴露队友（队友被全场铁证锁死必出才可倒钩）；多狼存活时统一集火同一非坏鸭活人。
输出格式：先1句极简理由，最后一行只写「投票：X号」或「投票：skip」。`;

export function buildPublicRoleRules(engine, mode = 'speech') {
  const rules = [];
  const hasMorph = isRoleEnabledInRoom(engine, 'morphling');
  const hasPeli = isRoleEnabledInRoom(engine, 'pelican');
  const hasBomb = isRoleEnabledInRoom(engine, 'demolitionist');
  const hasPro = isRoleEnabledInRoom(engine, 'professional');
  const hasCan = isRoleEnabledInRoom(engine, 'canadian');
  const hasCeleb = isRoleEnabledInRoom(engine, 'celebrity');
  const hasBird = isRoleEnabledInRoom(engine, 'birdwatcher');
  const hasSheriff = isRoleEnabledInRoom(engine, 'sheriff');
  const hasDet = isRoleEnabledInRoom(engine, 'detective');
  const hasDodo = isRoleEnabledInRoom(engine, 'dodo');

  if (mode === 'vote') {
    if (hasMorph) {
      rules.push('- 变形鸭：若有人撞见两个同号/假冒分身或目标有强互保，防变形鸭顶包别盲投被冒充者；亲眼见当面变身/现原形必投真凶。');
    }
    if (hasPeli) {
      rules.push('- 鹈鹕：无尸吞人开会消化；若有人刀死鹈鹕救出肚中人，蹦出者不是混刀，真警长见非自己带刀杀鹈鹕必投该带刀坏鸭；亲眼见吞人必投鹈鹕。');
    }
    if (hasBomb) {
      rules.push('- 炸弹王：定时炸弹会击鼓传花，不冤枉被动传弹好人。');
    }
    if (hasPro) {
      rules.push('- 专业杀手：刀杀后尸体对好人隐身，好人踩到会自动报警；不冤枉意外踩尸报警的好人。');
    }
    if (hasCan) {
      rules.push('- 加拿大：被杀/炸/吞1秒后凶手强制自动报警（非自爆）；结合报尸人动线辨别真伪。');
    }
    if (hasCeleb) {
      rules.push('- 网红：遇害瞬间仅存活好人收到死亡时刻广播；核对网红遇害瞬间谁和谁同场互证。');
    }
    if (hasBird) {
      rules.push('- 观鸟者：可隔一堵墙/锁门窥视隔壁，核对其隔墙目击的房间合理性。');
    }
    if (hasSheriff || hasDet) {
      rules.push(
        `- 神职对跳：真${[hasSheriff ? '警长' : '', hasDet ? '侦探' : ''].filter(Boolean).join('/')}场上唯一，若活人悍跳你的唯一职业无条件投假货。`
      );
    }
    if (hasDodo) {
      rules.push('- 呆呆鸟：被投出局立刻单人截胡赢（好人/坏鸭全判负）！首轮存活6人以上且无硬铁证时，见主动递软破绽/求投者宁可 skip 也不送票；坏鸭/鹈鹕亦严禁送票给呆呆鸟。');
    }
    return rules.length ? `【本局公开职业规则】\n${rules.join('\n')}` : '';
  }

  if (hasMorph) {
    rules.push('- 变形鸭：记样貌后可变形嫁祸。若目标有强证人或有人撞见“两个X号/假冒自己”，先考虑顶包别盲投；亲眼见当面变身/现原形100%铁狼必出。若见已阵亡死人钻密道/动手，属变形鸭顶脸，勿喊出死人。');
  }
  if (hasPeli) {
    rules.push('- 鹈鹕：中立独赢，整只吞人不留尸，开会消化。无尸失踪要盘查落单者与拍铃人；亲眼见吞人优先全票出。若鹈鹕被刀死放出肚中人，绝不是人群混刀，刀手确定带刀需核实真假警长。');
  }
  if (hasBomb) {
    rules.push('- 炸弹王：埋弹1.8秒后响并可击鼓传花，传弹者未必是凶手，重点问最初响弹者之前贴近过谁。');
  }
  if (hasPro) {
    rules.push('- 专业杀手：刀杀后尸体对好人隐身，好人踩到尸体位置会意外自动报警，因此报尸者未必是凶手。');
  }
  if (hasCan) {
    rules.push(
      `- 加拿大：被杀/炸/吞1秒后系统强制凶手自动报警（非自爆、无额外提示音）；报尸路线断层高度怀疑触发强制报警${
        hasDodo ? '（同时防呆呆鸟抢报装慌骗票，真加拿大仅在有人假冒或被质疑时再亮身份）' : ''
      }。`
    );
  }
  if (hasCeleb) {
    rules.push('- 网红：遇害瞬间仅好人阵营会收到死亡时刻提示，好人可用“网红死的那一刻谁在我身边”互证不在场，坏鸭收不到该提示。');
  }
  if (hasBird) {
    rules.push('- 观鸟者：可隔一堵内墙或锁门窥视隔壁房间（320px），能看穿关门暗杀。');
  }
  if (hasSheriff || hasDet) {
    const parts = [];
    if (hasSheriff) parts.push('警长误杀好人同地双尸' + (hasDodo ? '，刀呆呆鸟不误杀' : ''));
    if (hasDet) parts.push('侦探每轮限验1名活人查本轮是否杀过人（无查尸体血迹方向机制），未验严禁凭空编造');
    parts.push('神职唯一，遇悍跳立刻对跳拆穿');
    rules.push(`- 神职：${parts.join('；')}。`);
  }
  if (hasDodo) {
    rules.push('- 呆呆鸟：被投出局立刻独赢！无作案铁证时，见主动称“路线乱/票我也行”者谨防钓鱼，别全票送赢。');
  }
  return rules.length ? `【本局公开职业规则】\n${rules.join('\n')}` : '';
}

function buildSelfRoleGuide(player, engine, mode = 'speech') {
  if (!player) return '';
  const hasDet = isRoleEnabledInRoom(engine, 'detective');
  const hasMultiDuck = (engine?.duckCount || 1) >= 2;

  if (mode === 'vote') {
    if (player.role === 'pelican') {
      return '【我的身份立场】鹈鹕中立独赢：挑拨互投或冲票威胁者，严禁送票给呆呆鸟。';
    }
    if (player.role === 'dodo') {
      return '【我的身份立场】呆呆鸟：被投出局即独赢，投票随意或 skip。';
    }
    return '';
  }

  if (isDuckRole(player.role)) {
    const teamHint = hasMultiDuck ? '多狼严禁路线打队友脸或无意义撞车，自己权衡联手冲票、深水倒钩或借势反咬；' : '';
    return `【坏鸭胜负与底线】赢法：压制好人人数或靠失火危机直赢。${teamHint}利用信息差自己制定博弈策略（装平民、倒钩、反咬、假跳皆可自选），绝不甩锅死人、绝不自曝身份！`;
  }
  if (player.role === 'pelican') {
    return '【鹈鹕胜负与底线】赢法：吞光全场单人独赢。自己决定何时挑拨好人坏鸭互咬、何时低调潜伏；严禁公开发言提“在我肚子里/我吞了谁/我是鹈鹕”，吞人记录只藏心声！';
  }
  if (player.role === 'dodo') {
    return '【呆呆鸟胜负与底线】唯一赢法：在圆桌被投出局截胡独赢。自己设计如何演得像破绽百出又在拼命辩解的坏鸭，切忌直白喊“投我没意见”让人识破。';
  }
  if (player.role === 'detective') {
    return '【侦探身份边界】仅报真实查验结果（严禁编造）；自己权衡立刻亮牌带队还是先藏身份听后置位，遇假侦探必对跳拆穿。';
  }
  if (player.role === 'sheriff') {
    return '【警长身份边界】场上唯一真警长；自己权衡何时藏刀威慑、何时亮牌压票，遇假警长必对跳拆穿。';
  }
  if (player.role === 'canadian') {
    return '【加拿大身份边界】被杀/炸/吞1秒后凶手会被强制自动报警；自己权衡隐藏防刀威慑或关键时刻亮明拆穿骗票。';
  }
  if (player.role === 'celebrity') {
    return '【网红身份边界】你遇害瞬间全体好人会收到精确时刻广播；自己权衡隐藏身份防被精准针对。';
  }
  if (player.role === 'birdwatcher') {
    return '【观鸟者身份边界】你可隔一堵内墙或锁门窥视隔壁；自己权衡立刻报出隔墙观察，或先听嫌疑人编假位置再一锤定音。';
  }
  return '';
}

export function buildSpeechSystemPrompt(player, engine) {
  return [
    SPEECH_BASE_RULES,
    buildPublicRoleRules(engine, 'speech'),
    buildSelfRoleGuide(player, engine, 'speech'),
    SPEECH_OUTPUT_FORMAT
  ]
    .filter(Boolean)
    .join('\n\n');
}

export function buildVoteSystemPrompt(player, engine) {
  return [
    VOTE_BASE_RULES,
    buildPublicRoleRules(engine, 'vote'),
    buildSelfRoleGuide(player, engine, 'vote')
  ]
    .filter(Boolean)
    .join('\n\n');
}

const SHERIFF_CLAIM_RE = /(?:^|[，,。！？!\s])(?:我(?:就是|才是|是)?真?警长)(?![吗么？?])/;
const DET_CLAIM_RE =
  /(?:^|[，,。！？!\s])(?:我(?:就是|才是|是)?真?侦探)(?![吗么？?])|(?:^|[，,。！？!\s])(?:我(?:刚才?|本轮)?|刚|刚才)?(?:亲手)?(?:查验|验[了出过]?)\s*\d+号[^，。！？]{0,8}(?:带血|有血|血手印|无血|清白)/;
const BLATANT_DODO_BAIT_RE =
  /说漏嘴|千万别投我|忘了按报警|(?:投|归|票|出)我(?:也行|没意见|也认|吧|不反对|无所谓|随便)|要投就投|先清我也行|推我出局不冤|不信就冲我来|怎么(?:路过|突然|莫名其妙)就?自动报警|别因为[^，。！？]{0,8}加拿大就投我|路线我?(?:也|都)?(?:有点|记)?乱|路线(?:记)?不清|洗不白|洗不清|不急着洗自己|票就在我和\d+号之间/;
const SUBTLE_DODO_BAIT_RE = /那段再说|解释不清|没咋做任务|随便晃|乱晃/;

function isRoleEnabledInRoom(engine, roleId) {
  if (!engine?.enableSpecialRoles) return false;
  if (!engine.enabledRoles || typeof engine.enabledRoles !== 'object') return true;
  return Boolean(engine.enabledRoles[roleId]);
}

function isDodoEnabledInRoom(engine) {
  return isRoleEnabledInRoom(engine, 'dodo');
}

function detectPublicDodoBaits(engine, aliveOthers) {
  const blatant = new Set();
  const warned = new Set();
  if (!isDodoEnabledInRoom(engine)) {
    return { blatant, warned };
  }
  const scanLine = (speakerName, text) => {
    const s = String(text || '');
    if (speakerName && aliveOthers.includes(speakerName)) {
      if (BLATANT_DODO_BAIT_RE.test(s)) {
        blatant.add(speakerName);
        warned.add(speakerName);
      } else if (SUBTLE_DODO_BAIT_RE.test(s)) {
        warned.add(speakerName);
      }
    }
    for (const name of aliveOthers) {
      if (name === speakerName || !s.includes(name)) continue;
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`${esc}[^，。！？]{0,10}(?:更?像|就是|是)呆呆鸟`).test(s)) {
        warned.add(name);
      }
    }
  };
  for (const h of engine.meetingHistory || []) {
    for (const line of h.highlights || []) {
      const m = String(line).match(/^(\d+号)[:：]\s*「?(.*)/);
      if (m) scanLine(m[1], m[2]);
    }
    for (const t of h.transcript || []) scanLine(t.speakerName, t.text);
  }
  for (const t of engine.meeting?.transcript || []) {
    scanLine(t.speakerName, t.text);
  }
  return { blatant, warned };
}

function claimsRoleInText(text, re) {
  return assertedClauses(text).some((clause) => !/^\d+号/.test(clause.trim()) && re.test(clause));
}

function witnessedPelicanKiller(text, aliveOthers) {
  const clauses = assertedClauses(text);
  const pelicans = new Set(clauses.flatMap(c =>
    [...c.matchAll(/(\d+号)(?:就是|是)鹈鹕|鹈鹕\s*(\d+号)/g)].map(m => m[1] || m[2])));
  for (const clause of clauses) {
    if (!/亲眼|我(?:刚|当时)?(?:看见|看到|目睹|见到|被)|把我救|救了我/.test(clause)) continue;
    const hit = clause.match(/(\d+号)[^\d号]{0,12}(?:刀死|刀了|干掉|杀了|斩了)(?:了)?\s*(鹈鹕|\d+号)/);
    if (hit && aliveOthers.includes(hit[1]) && (hit[2] === '鹈鹕' || pelicans.has(hit[2]))) return hit[1];
  }
  return null;
}

export const MAX_FOLLOWUP_SPEECHES = 3;

export function buildCompactContext(player, engine, aliveOthers, followUp = null, mode = 'speech') {
  const isVoteMode = mode === 'vote' || engine.phase === 'vote';
  const m = engine.meeting;
  const hasMorph = isRoleEnabledInRoom(engine, 'morphling');
  const hasPeli = isRoleEnabledInRoom(engine, 'pelican');
  const hasDet = isRoleEnabledInRoom(engine, 'detective');
  const hasSheriff = isRoleEnabledInRoom(engine, 'sheriff');
  const hasDodo = isRoleEnabledInRoom(engine, 'dodo');
  const duckMates =
    isDuckRole(player.role)
      ? engine.players
          .filter((p) => isDuckRole(p.role) && p.id !== player.id)
          .map((p) => `${p.name}(${ROLES[p.role].name})`)
      : [];
  const duckMateNames = new Set(
    isDuckRole(player.role)
      ? engine.players.filter((p) => isDuckRole(p.role) && p.id !== player.id).map((p) => p.name)
      : []
  );
  const now = Date.now();
  const privateSelfActions = (player.hardClues || [])
    .filter((c) => c.text.startsWith('【私密行动】'))
    .slice(-4)
    .map((c) => c.text.replace(/^【私密行动】/, ''));
  const hardClues = (player.hardClues || [])
    .filter(
      (c) =>
        !c.text.startsWith('【私密行动】') &&
        (!c.target || aliveOthers.includes(c.target)) &&
        !(c.target && duckMateNames.has(c.target))
    )
    .slice(-4)
    .map((c) => c.text);
  const deadHardFaceClues =
    ROLES[player.role].faction === 'goose'
      ? (player.hardClues || [])
          .filter((c) => {
            if (c.text.startsWith('【私密行动】') || !c.target || c.target === player.name) return false;
            if (aliveOthers.includes(c.target) || c.score < 65) return false;
            // Seeing a Pelican swallow, a live Morphling reveal (target IS the Morphling), or Sheriff's own kill is NOT someone wearing target's face!
            if (/整只吞掉|当面解除变身|现出真身|当面变身/.test(c.text)) return false;
            // Only treat as "dead player's face used by Morphling" if the target was ALREADY eliminated in an earlier round!
            // If they died later in THIS same round (e.g. Professional Killer killed 8号 then got eaten by Pelican), they were alive when witnessed!
            const targetObj = engine.players.find((p) => p.name === c.target);
            if (targetObj && targetObj.diedRound === (m.round || 1)) return false;
            const iKilledThem = (player.hardClues || []).some(
              (h) => /亲手刀掉|当面拔刀正法|亲手拔刀正法/.test(h.text) && h.text.includes(c.target)
            );
            return !iKilledThem;
          })
          .slice(-2)
      : [];
  const formattedClues = player.clues
    .filter((c) => {
      if (c.text.startsWith('【私密行动】')) return false;
      if (c.target && duckMateNames.has(c.target) && c.score > 0) return false;
      // Drop roam-chat route-check clues from players who are already dead so living seats don't fact-check dead victims!
      const claimer = c.text.match(/(\d+号)自称刚从/)?.[1];
      if (claimer && !aliveOthers.includes(claimer)) return false;
      return (
        c.score !== 0 ||
        c.text.includes('做任务') ||
        c.text.includes('倒地现场') ||
        c.text.includes('共同发现') ||
        c.text.includes('烤鹅腿') ||
        c.text.includes('惨叫声') ||
        c.text.includes('爆炸') ||
        c.text.includes('约定抱团') ||
        c.text.includes('自称刚从') ||
        c.text.includes('加拿大') ||
        c.text.includes('炸弹')
      );
    })
    .slice(-4)
    .map((c) => {
      if (c.target && c.target !== player.name && !aliveOthers.includes(c.target) && c.score >= 65) {
        const iKilledThem = (player.hardClues || []).some(
          (h) => /亲手刀掉|当面拔刀正法|亲手拔刀正法/.test(h.text) && h.text.includes(c.target)
        );
        if (/整只吞掉|当面解除变身|现出真身|当面变身/.test(c.text) || iKilledThem) {
          return `${c.text}（${c.target}已阵亡）`;
        }
        return `${c.text.replace(/（100%铁狼实锤！）|（实锤坏鸭）/g, '')}（⚠️注意：${c.target}本轮已阵亡不可投票，说明可能有变形鸭顶着${c.target}的脸作案！）`;
      }
      return c.text;
    });
  // Deduplicated plain room sightings (NO confusing "27秒前 / 14秒前" stopwatches!)
  const seenMap = new Map();
  for (const s of player.ai.sightings || []) {
    if (now - s.at <= 90000) {
      seenMap.set(s.name, s.room);
    }
  }
  const recentSightings = [...seenMap.entries()].map(([name, room]) => `在${room}见过${name}`);

  const contradictions = detectTranscriptContradictions(player, engine, now);
  const { summaryText: priorRoundsText, silencedAlerts } = buildPriorRoundsSummary(player, engine, aliveOthers);
  const coTravelNames = [...(player.ai.coTravelCounts || [])].filter(([, count]) => count >= 3).map(([name]) => name);
  const trustedNames = aliveOthers.filter(n => (player.suspectScores.get(n) || 0) <= -14);
  const exposedWitnesses = (player.ai.exposedTo || []).filter((n) => aliveOthers.includes(n));

  const deadPlayers = engine.players.filter((p) => !p.alive);
  const deadLabels = deadPlayers.map((p) => {
    if (p.name === m.victimName) return `${p.name}(本轮遇害)`;
    if (p.diedRound === (m.round || 1)) return `${p.name}(本轮已阵亡)`;
    return `${p.name}(已出局)`;
  });
  const endgameCount = aliveOthers.length + 1;
  const isGoodPlayer = ROLES[player.role].faction === 'goose';
  const queue = m.speakerQueue || [];
  const myQueueIdx = queue.indexOf(player.id);
  const remainingSpeakers = (myQueueIdx >= 0 ? queue.slice(myQueueIdx + 1) : [])
    .map((id) => engine.players.find((p) => p.id === id && p.alive)?.name)
    .filter(Boolean);
  const alreadySpoken = (m.transcript || []).map((t) => t.speakerName);

  // Table-wide public deduction reminders (strictly from public transcript — zero hidden leaks!)
  const tableTwinWarned = [];
  const aliveSet = new Set([player.name, ...aliveOthers]);
  const detClaimers = [];
  const sheriffClaimers = [];
  let hasSingleSidedTableClaim = false;
  let sheriffArmedPelicanKiller = '';
  let sheriffFakeClaimer = '';
  let detectiveFakeClaimer = '';
  const allPublicEntries = [
    ...(engine.meetingHistory || []).flatMap((h) => h.transcript || []),
    ...(m.transcript || [])
  ];
  for (const entry of allPublicEntries) {
    if (!aliveSet.has(entry.speakerName)) continue;
    if (!detClaimers.includes(entry.speakerName) && claimsRoleInText(entry.text, DET_CLAIM_RE)) {
      detClaimers.push(entry.speakerName);
    }
    if (!sheriffClaimers.includes(entry.speakerName) && claimsRoleInText(entry.text, SHERIFF_CLAIM_RE)) {
      sheriffClaimers.push(entry.speakerName);
    }
  }
  for (const entry of m.transcript || []) {
    if (
      entry.speakerId !== player.id &&
      aliveOthers.includes(entry.speakerName) &&
      (/亲眼|钻(?:地下)?密道|当面刀|一刀杀|查杀|带血|血手印|从.*跑/.test(entry.text) ||
        claimsRoleInText(entry.text, DET_CLAIM_RE) ||
        claimsRoleInText(entry.text, SHERIFF_CLAIM_RE))
    ) {
      hasSingleSidedTableClaim = true;
    }
    for (const name of aliveOthers) {
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (
        !tableTwinWarned.includes(name) &&
        new RegExp(`(?:两个|双|假冒|冒充|顶着)${esc}|假${esc}`).test(entry.text)
      ) {
        tableTwinWarned.push(name);
      }
    }
    if (player.role === 'sheriff') {
      sheriffArmedPelicanKiller ||= witnessedPelicanKiller(entry.text, aliveOthers);
    }
  }
  if (player.role === 'sheriff') {
    sheriffFakeClaimer = sheriffClaimers.find((n) => n !== player.name) || '';
  }
  if (player.role === 'detective') {
    detectiveFakeClaimer = detClaimers.find((n) => n !== player.name) || '';
  }
  const { warned: dodoWarnedSet } = detectPublicDodoBaits(engine, aliveOthers);
  const tableDodoSuspects = [...dodoWarnedSet].filter(
    (n) => !(player.hardClues || []).some((c) => c.target === n && c.score >= 95)
  );
  const tableRoleClashes = [];
  if (detClaimers.length >= 2) {
    tableRoleClashes.push(
      `⚔️【真假侦探对跳！】${detClaimers.join(' 与 ')} 都在自称侦探！场上最多只有1个真侦探，两人里必有一只在撒谎的坏鸭/鹈鹕！请核对双方路线、目击证人与给谁发假金水，切勿盲信先跳的人！`
    );
  }
  if (sheriffClaimers.length >= 2) {
    tableRoleClashes.push(
      `⚔️【真假警长对跳！】${sheriffClaimers.join(' 与 ')} 都在自称警长！场上只有1个真警长，两人里必有一只在撒谎悍跳！请结合动线与目击证人分辨真假！`
    );
  }
  const detectiveInspectClue =
    player.role === 'detective'
      ? [...(player.hardClues || [])].reverse().find((c) => c.text.includes('侦探查验'))?.text || ''
      : '';
  const myLastEntry =
    engine.phase === 'vote'
      ? [...(m.transcript || [])].reverse().find((t) => t.speakerId === player.id) || null
      : null;
  const myOwnLastSpeech = myLastEntry?.text || '';
  const myOwnLastThought = myLastEntry?.thought || '';

  // Duck "90% truth" alibi, 2-Duck team coordination & proactive deception brief
  let duckAlibiGuide = '';
  let duckTeamSync = '';
  let deceptionBrief = '';
  if (isDuckRole(player.role)) {
    const aliveSeenNonDucks = [
      ...new Set(
        (player.ai.sightings || [])
          .filter((s) => now - s.at <= 90000 && aliveOthers.includes(s.name) && !duckMateNames.has(s.name))
          .map((s) => s.name)
      )
    ];
    const aliveSeenRooms = [
      ...new Set(
        (player.ai.sightings || [])
          .filter((s) => now - s.at <= 90000 && aliveOthers.includes(s.name) && !duckMateNames.has(s.name))
          .map((s) => s.room)
      )
    ];
    if (aliveSeenRooms.length) {
      duckAlibiGuide = `🎭【坏鸭九真一假圆谎铁律】活人在【${aliveSeenRooms.join('、')}】见过你（绝不否认这些房间）；隐藏作案/钻密道，也别主动提自己连续接触死者，顺时间差圆谎。`;
    }
    const aliveMateNames = [...duckMateNames].filter((n) => aliveOthers.includes(n));
    const nonDuckAlive = aliveOthers.filter((n) => !duckMateNames.has(n));
    const mateClaimedDet = aliveMateNames.find((n) => detClaimers.includes(n)) || '';
    if (aliveMateNames.length) {
      const aliveTotal = aliveOthers.length + 1;
      const aliveDuckTotal = aliveMateNames.length + 1;
      const mateSpeeches = (m.transcript || [])
        .filter((t) => aliveMateNames.includes(t.speakerName))
        .map((t) => {
          const push = extractDeclaredVote(t.text, nonDuckAlive) || [...extractAccusedTargets(t.text, nonDuckAlive).keys()][0];
          return `${t.speakerName}刚说「${t.text.slice(0, 42)}」${push ? `（目标倾向:${push}）` : ''}`;
        });
      const mateIsReporter = m.reason === 'body' && aliveMateNames.includes(m.reporterName);
      const duckPlanNote =
        player.ai.duckPlan && player.ai.duckPlan.round === (m.round || 1)
          ? ` 你们路上刚私下密谋过（${player.ai.duckPlan.summary}），请尽量顺着这个约定打配合！`
          : '';
      duckTeamSync = `🤝【双狼协同作战】当前存活${aliveTotal}人（含你们${aliveDuckTotal}只坏鸭），切忌双狼分票或互相打脸！${
        mateSpeeches.length
          ? `队友动向：${mateSpeeches.join('；')}——请顺着队友口径帮腔或与队友齐票集火同一非坏鸭活人（除非队友已被2+人铁证锁死才倒钩）！`
          : `你先发言，给队友留好帮腔空间，挑1名非呆呆鸟活人集中引导焦点！`
      }${duckPlanNote}${
        mateIsReporter
          ? `若有人怀疑队友 ${m.reporterName} 是“刀中加拿大被迫自爆”，立刻帮腔质疑“尸体又不会亮身份凭什么硬扣死者是加拿大，别被人带节奏”！`
          : ''
      }`;
    }

    if (!isVoteMode) {
      const factBits = [];
      if (exposedWitnesses.length === 1) {
        factBits.push(`目前仅 ${exposedWitnesses[0]} 单人看见过你异常（1v1 信息差）`);
      }
      if (mateClaimedDet && hasDet) {
        factBits.push(`队友 ${mateClaimedDet} 已声明侦探（勿与其抢跳撞车）`);
      } else if (hasDet && !detClaimers.length) {
        factBits.push(`目前尚未有活人跳侦探（侦探每轮只能验1人，第${m.round || 1}轮不可超额报验）`);
      }
      if (factBits.length) {
        deceptionBrief = `📊【坏鸭局势信息差】${factBits.join('；')}——具体如何布局由你自主判断。`;
      }
    }
  } else if (player.role === 'pelican' && !isVoteMode) {
    deceptionBrief = `📊【鹈鹕局势信息差】当前场上剩余 ${aliveOthers.length + 1} 人，好人与坏鸭都在互相猜疑——自行决定保谁、推谁最利于你活到吞光全场。`;
  }

  const threatLabel = hasPeli ? '狼/鹈鹕' : '坏鸭';
  const lines = [
    `【我是谁】${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}${
      duckMates.length ? ` | 坏鸭队友(严禁误投):${duckMates.join('、')}` : ''
    }`,
    deadLabels.length
      ? `💀【已阵亡/出局（严禁点名或投死人）】${deadLabels.join('、')}`
      : '',
    `【当前存活】${[player.name, ...aliveOthers].join('、')}`,
    endgameCount === 3
      ? (() => {
          const lastHist = engine.meetingHistory?.at(-1);
          if (lastHist?.ejectedVictim) {
            const alivePushers = (lastHist.ejectedPushers || []).filter((n) => aliveOthers.includes(n));
            const iHadHardProofOnEjected = (player.hardClues || []).some(
              (c) => c.target === lastHist.ejectedVictim && c.score >= 65
            );
            const pushHint =
              alivePushers.length && !iHadHardProofOnEjected
                ? `上轮带头推 ${lastHist.ejectedVictim} 的活人是【${alivePushers.join('、')}】，重点复盘是不是他在带节奏抗推好人！`
                : '';
            return `🚨【3人决胜轮复盘！】上轮放逐了【${lastHist.ejectedVictim}】但游戏仍未结束，说明场上仍剩最后一只${threatLabel}！现在只剩3人，其余两人里必有真凶！${pushHint}绝不能再投错！`;
          }
          return `🚨【3人决胜轮！】全场只剩3人，另外两人里必有最后一只${threatLabel}，务必结合前轮动线果断锁定真凶！`;
        })()
      : '',
    isVoteMode
      ? '【投票阶段】所有存活玩家已发言，请根据完整记录定票。'
      : remainingSpeakers.length
        ? `【发言顺位】已发言:${alreadySpoken.join('、') || '无'} | 后置位未发言:${remainingSpeakers.join('、')}（想听谁发言只能点这些后置位活人）`
        : `【发言顺位】我是末置位（最后一位发言！说完立刻投票，直接定票或弃票！）`,
    isGoodPlayer && endgameCount <= 4
      ? `【${endgameCount}人残局】结合案发地点、亲眼目击和公开发言定票；平票则无人出局。`
      : '',
    hardClues.length
      ? `🚨【我的永久铁证(绝对事实${isVoteMode ? '' : '，第一句直接点号数说清地点和行为'})】${hardClues.join('；')}`
      : '',
    hasMorph && deadHardFaceClues.length
      ? `🎭【死人现身＝变形鸭顶包！】你之前看见“${deadHardFaceClues.map((c) => c.target).join('、')}”钻密道/动手，但对方已阵亡！严禁投死人，这是变形鸭顶脸嫁祸！`
      : '',
    !isVoteMode && privateSelfActions.length
      ? `🤫【我的本轮私密行动（仅限心声参考，绝禁写进发言）】${privateSelfActions.join('；')}`
      : '',
    hasPeli && sheriffArmedPelicanKiller
      ? `【警长交叉核实】有人作证看见 ${sheriffArmedPelicanKiller} 带刀杀了鹈鹕。你是唯一真警长，留意证人是否可信${hasMorph ? '、动手者是否可能变形' : ''}。`
      : '',
    hasSheriff && sheriffFakeClaimer
      ? `🚨【警长抓假跳！】${sheriffFakeClaimer} 敢悍跳警长！你是唯一真警长，${sheriffFakeClaimer} 必是假跳，铁票出 ${sheriffFakeClaimer}！`
      : '',
    hasDet && detectiveFakeClaimer
      ? `🚨【侦探抓假跳！】${detectiveFakeClaimer} 敢冒充侦探报假查验！你是唯一真侦探，立刻对跳拆穿并铁票出 ${detectiveFakeClaimer}！`
      : '',
    ...tableRoleClashes,
    hasDodo && player.role !== 'dodo' && tableDodoSuspects.length
      ? `🤡【高度防呆呆鸟预警】本局【${tableDodoSuspects.join('、')}】有钓鱼求投嫌疑，无硬铁证绝别投给 ${tableDodoSuspects.join('、')}！`
      : '',
    hasDodo &&
    player.role !== 'dodo' &&
    (m.round || 1) === 1 &&
    endgameCount >= 6 &&
    !hardClues.length &&
    !tableRoleClashes.length
      ? `🛡️【首轮防呆呆鸟纪律】开着呆呆鸟且无硬铁证，别因口误凑票，可先 skip 保稳。`
      : '',
    !isVoteMode && isGoodPlayer && (hasSingleSidedTableClaim || tableRoleClashes.length)
      ? `🧠【识破假消息与诈术】先比对路线与证人，不轻信单边指认或悍跳。`
      : '',
    player.role === 'detective'
      ? player.inspectedThisRound && detectiveInspectClue
        ? `🔍【本轮查验结果】${detectiveInspectClue}（其余人本轮未验）`
        : !isVoteMode
          ? `🚨【本轮查验状态】尚未查验任何人，严禁编造验血结果！`
          : ''
      : '',
    silencedAlerts.length ? silencedAlerts.map((a) => a.text).join('；') : '',
    contradictions.length ? `⚠️【房间位置矛盾】${contradictions.map((c) => c.text).join('；')}` : '',
    !isVoteMode && isDuckRole(player.role) && exposedWitnesses.length
      ? `⚠️【暴露风险】${exposedWitnesses.join('、')}看到了我行凶/钻密道，冷静质疑其说法，绝不承认！`
      : '',
    hasMorph
      ? (() => {
          if (player.ai.spottedFakeOf?.size) {
            const fakedNames = [...player.ai.spottedFakeOf];
            const revealedDead = (player.hardClues || [])
              .filter((c) => c.target && !aliveOthers.includes(c.target) && /当面解除变身|现出真身|当面变身/.test(c.text))
              .map((c) => c.target);
            if (revealedDead.length) {
              return `🎭【分身案已破】假冒【${fakedNames.join('、')}】的变形鸭已现真身【${[...new Set(revealedDead)].join('、')}】并阵亡，真${fakedNames.join('、')}是被顶包的好人别误投！`;
            }
            return `🎭【双重分身警报】我亲眼撞见过假冒【${fakedNames.join('、')}】的变形鸭！别被顶包嫁祸骗了！`;
          }
          return tableTwinWarned.length
            ? `🎭【圆桌分身提醒】有人通报出现过两个【${tableTwinWarned.join('、')}】，防变形鸭顶包，别盲投被冒充者！`
            : '';
        })()
      : '',
    myOwnLastSpeech
      ? `📌【我刚才的发言表态(投票务必言行一致)】“${myOwnLastSpeech}”${
          myOwnLastThought ? `（我刚才内心定论：${myOwnLastThought}）` : ''
        }`
      : '',
    !isVoteMode ? duckAlibiGuide : '',
    duckTeamSync,
    !isVoteMode ? deceptionBrief : '',
    player.ai.strategyNotes?.length
      ? `🧠【我的跨轮私人战略笔记（延续之前的布局，绝不公开提及）】${player.ai.strategyNotes.slice(-2).join('；')}`
      : '',
    !isVoteMode && (player.ai.playbook?.meetingSummary || player.ai.playbook?.summary)
      ? `【人设风格】${player.ai.playbook.meetingSummary || player.ai.playbook.summary}`
      : '',
    player.coachWhisper &&
    (player.coachWhisper.scope === 'meeting' ||
      (() => {
        const h = parseCoachVoteHint(player.coachWhisper, aliveOthers);
        return Boolean(h.pushTarget || h.avoidTarget || h.forceSkip);
      })())
      ? `🎧【教练绝密耳麦密令(最高优先级${isVoteMode ? '' : '，自然融入不提教练'})】“${player.coachWhisper.text}”`
      : '',
    `【第${m.round || 1}轮案情】${
      m.reason === 'body'
        ? `${m.reporterName}在${m.location}发现${m.victimName}遇害并报尸报警${
            m.deathCause === 'bomb'
              ? '（死因：定时炸弹爆炸，炸弹会击鼓传花传递）'
              : m.deathCause === 'professional'
                ? '（注意：此尸体对好人隐身，好人踩到时会自动触发报警，报尸者未必是凶手）'
                : ''
          }`
        : `${m.reporterName}拍紧急会议铃`
    }${
      m.digestedNames?.length
        ? `（⚠️开会瞬间鹈鹕腹中的 ${m.digestedNames.join('、')} 已消化阵亡，现在投出鹈鹕救不回死者，但可防其继续吞人独赢）`
        : ''
    }`,
    !isVoteMode && m.canadianTrigger && m.reporterId === player.id
      ? `🚨【加拿大1秒自爆急救辩解指南】你刚${
          m.deathCause === 'swallow' ? '吞掉' : m.deathCause === 'bomb' ? '炸死' : '刀中'
        }加拿大(${m.victimName})触发了强制自动报警（非自爆）！咬死自己刚进${m.location}主动报尸，绝不露怯，顺路线编假目击反驳。`
      : '',
    player.role === 'canadian' && m.reason === 'body'
      ? `🍁【加拿大独家视角】你才是活着的唯一真加拿大，【${m.victimName}】100% 不是加拿大触发的强制报警（非被质疑别首轮裸跳，保留防刀威慑）。${
          hasDodo ? `若【${m.reporterName}】装慌求别投，谨防呆呆鸟装强制报警骗票，切忌把票投给他！` : ''
        }`
      : '',
    !isVoteMode && player.role === 'dodo' && m.reason === 'body' && m.reporterId === player.id
      ? m.deathCause === 'bomb'
        ? `🃏【呆呆鸟高级钓鱼·装心虚炸弹王】你刚主动报了被炸死的 ${m.victimName}，装得像越描越黑的炸弹王诱票，别直白求投！`
        : `🃏【呆呆鸟高级钓鱼·装刀中加拿大】你刚主动抢报了 ${m.victimName}，装作不小心触发加拿大强制报警、强装镇定却圆不回来的嫌疑人诱票，别直白求投！`
      : '',
    `【我本轮走过的房间】${player.ai.roomHistory.slice(-8).join(' → ') || '红毯宴会厅'}`,
    recentSightings.length ? `【我刚才见过的玩家】${recentSightings.join('，')}` : '',
    formattedClues.length ? `【我的重点见闻】${formattedClues.join('；')}` : '',
    coTravelNames.length ? `【曾经同行一段】${coTravelNames.join('、')}（只为自己看见的路段作证）。` : '',
    trustedNames.length ? `【个人信任倾向】${trustedNames.join('、')}（不能证明案发位置）。` : '',
    priorRoundsText ? `📜【前轮会议记录】\n${priorRoundsText}` : '',
    player.ai.roundMemory?.length ? `【我的跨轮账本】${player.ai.roundMemory.slice(-3).join('；')}` : '',
    `【本轮${isVoteMode ? '完整发言记录' : '已听发言（直呼号数回应）'}】\n${
      m.transcript.slice(-12).map((t) => `${t.speakerName}: ${t.text}`).join('\n') || '（我是首位发言，按你的性格和局势自由开场，不必背完整路线，简短直奔重点或先过麦皆可）'
    }`,
    !isVoteMode && followUp
      ? `🔥【自由追问/回应轮（第${(m.followUpCount || 0) + 1}/${MAX_FOLLOWUP_SPEECHES}句 · 6~50字像真人插话一样直接回怼、解释、追问或简短过麦！）】${
          followUp.kind === 'add_clue'
            ? `你掌握针对 ${followUp.fromName} 的新线索（${followUp.clueText || followUp.reason}）。请直接补出这条关键事实，别重复首轮套话！`
            : `刚才 ${followUp.fromName} 提到：“${String(followUp.triggerText || '').slice(0, 60)}”。请直接正面回应/解释/反驳或反问，别重复首轮整段路线！`
        }`
      : ''
  ].filter(Boolean);
  return lines.join('\n');
}

function parseTwoLineSpeech(raw, fallbackSpeech) {
  const text = String(raw || '').trim();
  const spStart = text.match(/(?:^|[\s。！？!?；;])发言[:：]\s*/);
  const thoughtSrc = spStart ? text.slice(0, spStart.index + 1) : text;
  const thMatch = thoughtSrc.match(/(?:心声|思考)[:：]\s*([^\n]+)/);
  let speech = '';
  if (spStart) {
    const after = text.slice(spStart.index + spStart[0].length);
    const nextThought = after.search(/\n\s*(心声|思考)[:：]/);
    speech = (nextThought >= 0 ? after.slice(0, nextThought) : after).replace(/\r?\n+/g, ' ').trim();
  } else if (!/(?:心声|思考)[:：]/.test(text)) {
    speech = text.replace(/\r?\n+/g, ' ');
  }
  let thought = thMatch ? thMatch[1].replace(/\s*发言[:：][\s\S]*$/, '').trim() : '梳理路线再定票';
  speech = speech.replace(/^["'「“]+|["'」”]+$/g, '');
  // Clean punctuation-aware trim at 118 chars so deeper multi-sentence reasoning isn't cut off mid-argument!
  if (speech.length > 118) {
    const cut = speech.slice(0, 118);
    const punc = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    speech = punc >= 28 ? cut.slice(0, punc + 1) : cut;
  }
  // Repair upstream token-limit mid-sentence cutoffs (e.g. "...补画廊那段动向，谁贴过") into a complete sentence!
  if (
    speech.length >= 24 &&
    !/[。！？!?…」”]$/.test(speech) &&
    /(?:的|了|过|在|把|被|给|向|从|和|与|或|但|可|却|谁|哪|怎么|如果|因为|所以|贴|补|说|见|去|来|看|找|走|问|查|验)$/.test(speech)
  ) {
    const lastSent = Math.max(speech.lastIndexOf('。'), speech.lastIndexOf('！'), speech.lastIndexOf('？'));
    const lastComma = Math.max(speech.lastIndexOf('，'), speech.lastIndexOf('、'), speech.lastIndexOf(','));
    if (lastComma > lastSent && lastComma >= 18) {
      speech = `${speech.slice(0, lastComma)}。`;
    } else if (lastSent >= 18) {
      speech = speech.slice(0, lastSent + 1);
    }
  }
  thought = thought.replace(/^["'「“]+|["'」”]+$/g, '').slice(0, 64);
  return { speech: speech || fallbackSpeech, thought };
}

/**
 * Hard safety net: strips accidental LLM calls asking ALREADY-DEAD players to speak/give routes
 * or urging the table to vote out ALREADY-DEAD players!
 */
export function sanitizeDeadRouteRequests(speech, engine) {
  let s = String(speech || '');
  const deadNames = engine.players.filter((p) => !p.alive).map((p) => p.name);
  if (!deadNames.length) return s;
  for (const dn of deadNames) {
    const esc = dn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const badRouteRe = new RegExp(
      `(?:先?听|让|请|等|叫)?${esc}(?:也|再|先)?(?:补路线|报路线|报位置|说路线|解释|发言|怎么说|说清楚)[^。！？]*[。！？，,]?`,
      'g'
    );
    const badVoteRe = new RegExp(
      `(?:这轮|直接|全票|先|我|大家)?(?:先)?(?:投|出|票|放逐)(?:给|掉)?${esc}[^。！？，,]*[。！？，,]?`,
      'g'
    );
    if (badRouteRe.test(s)) {
      s = s.replace(badRouteRe, '');
    }
    if (badVoteRe.test(s)) {
      s = s.replace(badVoteRe, '');
    }
  }
  s = s.replace(/[，,]\s*$/, '。').replace(/^[，,。\s]+/, '').trim();
  return s || speech;
}

function isSelfConfessionText(text, player) {
  const s = String(text || '');
  if (!s) return false;
  const clauses = assertedClauses(s);
  if (player.role === 'pelican') {
    if (
      /(?:在我肚子里|我(?:亲口|刚)?吞了\d+号|我把\d+号吞|谁落单我盯谁)/.test(s) ||
      clauses.some((c) => /^\s*(?:其实)?我(?:就是|真是|确实是|本来就是|是)鹈鹕(?![吗么？?])/.test(c))
    ) {
      return true;
    }
  }
  if (isDuckRole(player.role)) {
    if (
      /(?:我(?:亲自|刚)?刀了\d+号|我给\d+号(?:装|埋)了(?:定时)?炸弹)/.test(s) ||
      clauses.some((c) => /^\s*(?:其实)?我(?:就是|真是|确实是|本来就是|是)(?:坏鸭|变形鸭|炸弹王|专业杀手)(?![吗么？?])/.test(c))
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Prevents accidental Pelican / Duck LLM self-confessions in public Round-Table speech
 * (e.g. Pelican blurting "6号在我肚子里" instead of keeping it in private inner thought).
 */
export function sanitizeSelfConfession(speech, player, fallbackSpeech) {
  const s = String(speech || '');
  if (!isSelfConfessionText(s, player)) return s;
  return fallbackSpeech;
}

function extractSafeLiveSpeechPreview(fullRaw, player, engine) {
  const rawBody = extractLiveSpeechPreview(fullRaw);
  if (!rawBody) return '';
  const sentences = rawBody.match(/[^。！？!?]+[。！？!?]/g);
  if (!sentences || !sentences.length) return '';
  const safeParts = [];
  for (const sent of sentences) {
    if (isSelfConfessionText(sent, player)) break;
    const cleaned = sanitizeDeadRouteRequests(sent, engine);
    if (cleaned !== sent.trim()) break;
    safeParts.push(sent);
  }
  return safeParts.join('').trim().slice(0, 118);
}

function finalizeLlmSpeech(rawContent, player, engine, fallback, latencyMs) {
  const parsed = parseTwoLineSpeech(rawContent, '');
  if (!parsed.speech) {
    return { speech: fallback.speech, thought: parsed.thought || fallback.thought, latencyMs, source: 'local' };
  }
  let speech = sanitizeDeadRouteRequests(parsed.speech, engine);
  if (isSelfConfessionText(speech, player)) {
    const sentences = speech.match(/[^。！？!?]+[。！？!?]?/g) || [];
    const safePrefix = [];
    for (const sent of sentences) {
      if (isSelfConfessionText(sent, player)) break;
      safePrefix.push(sent);
    }
    const kept = safePrefix.join('').trim();
    if (kept.length >= 8) {
      speech = kept;
    } else {
      return { speech: fallback.speech, thought: parsed.thought || fallback.thought, latencyMs, source: 'local' };
    }
  }
  return { speech, thought: parsed.thought, latencyMs, source: 'llm' };
}

export function extractLiveSpeechPreview(fullRaw) {
  const s = String(fullRaw || '');
  const spMatch = s.match(/(?:^|[\s。！？!?；;])发言[:：]\s*/);
  if (spMatch) {
    const afterSp = s.slice(spMatch.index + spMatch[0].length);
    const thIdx = afterSp.search(/\n?\s*(心声|思考)[:：]/);
    const body = thIdx >= 0 ? afterSp.slice(0, thIdx) : afterSp;
    return body.replace(/\r?\n/g, '').trim().slice(0, 118);
  }
  // Still streaming private thought before "发言：" -> hide completely!
  if (/^\s*(心声|思考|心|思)/.test(s)) return '';
  return '';
}

function matchNameOrSeat(text, names) {
  const s = String(text || '');
  if (!s || !names?.length) return null;
  // 1. Prefer the LAST seat explicitly bound to a vote verb (e.g. "2号像钓鱼，投5号" -> "5号", never "2号"!)
  const verbMatches = [...s.matchAll(/(?:投票|票给|投给|改投|定票|铁票|主推|放逐|投|票|出)\s*[:：]?\s*([1-9])(?!\d)号?/g)];
  for (let i = verbMatches.length - 1; i >= 0; i--) {
    const cand = `${verbMatches[i][1]}号`;
    if (names.includes(cand)) return cand;
  }
  // 2. Otherwise pick the LAST-mentioned valid seat name in the sentence (Chinese conclusion sits at the end!)
  let lastMatch = null;
  let lastPos = -1;
  for (const n of names) {
    const pos = s.lastIndexOf(n);
    if (pos > lastPos) {
      lastPos = pos;
      lastMatch = n;
    }
  }
  if (lastMatch) return lastMatch;
  // 3. Fallback: last bare seat digit (e.g. "5" -> "5号")
  const digits = [...s.matchAll(/([1-9])(?!\d)/g)];
  for (let i = digits.length - 1; i >= 0; i--) {
    const byNum = names.find((n) => n === `${digits[i][1]}号`);
    if (byNum) return byNum;
  }
  return null;
}

export function parseCoachVoteHint(whisperInput, aliveOthers) {
  const text = String(whisperInput?.text ?? whisperInput ?? '');
  const forceSkip = /弃票|别投人|跳过/.test(text.replace(/(?:不要|不准|禁止|不用|别|不)(?:弃票|跳过)/g, ''));
  let pushTarget = null;
  let avoidTarget = null;
  // Bind each verb to its own seat so a route or alibi elsewhere cannot become a vote.
  const orders = /((?:别|不要|暂不|先不|不)(?:投|出)|保|投|出|踩|重点盘)(?:给|掉)?\s*([1-8])(?!\d)号?/g;
  for (const [, verb, seat] of text.matchAll(orders)) {
    const name = seat + '号';
    if (!aliveOthers.includes(name)) continue;
    if (/别|不|保/.test(verb)) avoidTarget = name;
    else pushTarget = name;
  }
  for (const [, seat, claim] of text.matchAll(/([1-8])号\s*(?:是|像)?(好人|呆呆鸟|坏鸭|凶手|狼)/g)) {
    const name = seat + '号';
    if (!aliveOthers.includes(name)) continue;
    if (claim === '好人' || claim === '呆呆鸟') avoidTarget ??= name;
    else pushTarget ??= name;
  }
  return { pushTarget, avoidTarget, forceSkip };
}

/**
 * Extracts who a speaker EXPLICITLY declared they are voting for (e.g. "我投1号", "出2号").
 * Never confuses "见4号，投1号" or "别投错" with accusing 4号!
 */
export function extractDeclaredVote(text, candidateNames) {
  const s = String(text || '');
  for (const name of candidateNames) {
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const negRe = new RegExp(`(?:别|不要|先不|暂不)(?:投|出)(?:给)?${esc}`);
    if (negRe.test(s)) continue;
    const posRe = new RegExp(`(?:我|直接|这轮|优先|归票|跟票|还是)?(?:投|出|冲)(?:给|掉)?${esc}`);
    if (posRe.test(s)) return name;
  }
  return null;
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
          `(?:别|不要|先不|暂不)(?:投|出)(?:给)?${esc}|(?:两个|双|假冒|冒充|顶着)${esc}|假${esc}|${esc}[^，。！？]{0,10}(?:不是凶手|清白|无血迹|可信|作证|互证|互保|救出|脱险|跟我一起|一起赶到|一起走)`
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
          `(?:投|出|踩|冲)(?:给|掉)?${esc}|${esc}[^，。！？]{0,8}(?:可疑|嫌疑|最像|偏狼|像鹈鹕|没抱团|先交代|交代动线|带头推|抗推|逃不掉)`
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

function stackWitnessStatement(clue) {
  return clue.split('（')[0].replace('遭遇人群混刀！案发瞬间', '遭混刀，').replace('身边的只有：', '身边的只有');
}

function getAlibiPartners(player, engine, aliveOthers) {
  const set = new Set();
  for (const name of aliveOthers) {
    if ((player.suspectScores.get(name) || 0) <= -14) set.add(name);
    if ((player.ai.coTravelCounts?.get(name) || 0) >= 3) set.add(name);
  }
  // Also recognize mutual same-room corroboration spoken at the current Round Table,
  // but NEVER treat someone who just accused/pressed us at this table as an alibi buddy!
  const myRoomSet = new Set(player.ai.roomHistory.slice(-8));
  for (const entry of engine.meeting?.transcript || []) {
    if (!aliveOthers.includes(entry.speakerName)) continue;
    if (extractAccusedTargets(entry.text, [player.name]).has(player.name)) {
      set.delete(entry.speakerName);
      continue;
    }
    if (entry.text.includes(player.name) && /(?:见过|见|一起|抱团|互保|同场|作证)/.test(entry.text)) {
      const iSawThem = (player.ai.sightings || []).some((s) => s.name === entry.speakerName && myRoomSet.has(s.room));
      if (iSawThem) set.add(entry.speakerName);
    }
  }
  return [...set];
}

function extractDirectQuestionTarget(entry, candidateNames) {
  const text = String(entry?.text || '');
  if (!text) return null;
  const hasQuestion = /[？?]|怎么说|在哪|解释|交代|补路线|补一下|是不是|为什么|哪边|从哪|干嘛/.test(text);
  if (!hasQuestion) return null;
  for (const name of candidateNames) {
    if (name !== entry.speakerName && text.includes(name)) return name;
  }
  return null;
}

function extractPointedTargets(entry, candidateNames) {
  const text = String(entry?.text || '');
  const hits = new Map(extractAccusedTargets(text, candidateNames));
  for (const name of candidateNames) {
    if (name === entry.speakerName || !text.includes(name)) continue;
    const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (
      new RegExp(
        `(?:看见|看到|撞见|目睹)[^，。！？]{0,8}${esc}[^，。！？]{0,14}(?:从尸体|跑开|逃走|逃离|离开|出来|钻|动手|刀|吞|贴近)`
      ).test(text)
    ) {
      hits.set(name, Math.max(hits.get(name) || 0, 42));
    }
  }
  return hits;
}

/**
 * Selects the next follow-up speaker after the opening Round-Table statements.
 * Enforces strict caps: max 3 follow-up speeches total, max 1 per character.
 * Returns null immediately when no concrete unanswered question, accusation, or new clue warrants a reply.
 */
export function selectNextFollowUpSpeaker(meeting, engine) {
  if (!meeting || !engine) return null;
  if ((meeting.followUpCount || 0) >= MAX_FOLLOWUP_SPEECHES) return null;
  const transcript = meeting.transcript || [];
  if (!transcript.length) return null;

  const spokenFollow = meeting.followUpSpokenIds || new Set();
  const alive = engine.players.filter((p) => p.alive);
  const eligible = alive.filter((p) => !spokenFollow.has(p.id));
  if (!eligible.length) return null;

  const queueOrder = (id) => {
    const idx = (meeting.speakerQueue || []).indexOf(id);
    return idx >= 0 ? idx : 99;
  };
  const eligibleByEarly = [...eligible].sort((a, b) => queueOrder(a.id) - queueOrder(b.id));
  const lastEntry = transcript[transcript.length - 1];
  const lastEligibleNames = eligibleByEarly.filter((p) => p.id !== lastEntry.speakerId).map((p) => p.name);

  // Priority 1a: Last speaker asked an explicit question naming an eligible player -> hand floor directly to them!
  const askedName = extractDirectQuestionTarget(lastEntry, lastEligibleNames);
  if (askedName) {
    const target = eligibleByEarly.find((p) => p.name === askedName);
    if (target) {
      return {
        player: target,
        kind: 'reply_question',
        fromName: lastEntry.speakerName,
        triggerText: lastEntry.text,
        reason: `${lastEntry.speakerName}直接点名提问，由${target.name}回应`
      };
    }
  }

  // Priority 1b: Last speaker directly accused/implicated an eligible player -> prioritize earliest-speaking target!
  const lastAccused = extractPointedTargets(lastEntry, lastEligibleNames);
  if (lastAccused.size > 0) {
    const target = eligibleByEarly.find((p) => lastAccused.has(p.name));
    if (target) {
      return {
        player: target,
        kind: 'defend_accusation',
        fromName: lastEntry.speakerName,
        triggerText: lastEntry.text,
        reason: `${lastEntry.speakerName}刚刚指认了${target.name}，由${target.name}解释回应`
      };
    }
  }

  // Priority 2: Earlier opening-round speaker later accused or questioned by a subsequent speaker
  for (const cand of eligibleByEarly) {
    let myLastIdx = -1;
    for (let i = transcript.length - 1; i >= 0; i--) {
      if (transcript[i].speakerId === cand.id) {
        myLastIdx = i;
        break;
      }
    }
    const later = myLastIdx >= 0 ? transcript.slice(myLastIdx + 1) : transcript;
    for (let i = later.length - 1; i >= 0; i--) {
      const entry = later[i];
      if (entry.speakerId === cand.id) continue;
      const asked = extractDirectQuestionTarget(entry, [cand.name]);
      const accused = extractPointedTargets(entry, [cand.name]);
      if (asked || accused.has(cand.name)) {
        return {
          player: cand,
          kind: asked ? 'reply_question' : 'defend_accusation',
          fromName: entry.speakerName,
          triggerText: entry.text,
          reason: `${cand.name}早轮发言后被${entry.speakerName}点名质疑，补充回应`
        };
      }
    }
  }

  // Priority 3: A third eligible player holds a genuine unshared contradiction or fake-role clash raised AFTER they spoke
  for (const cand of eligibleByEarly) {
    let myLastIdx = -1;
    for (let i = transcript.length - 1; i >= 0; i--) {
      if (transcript[i].speakerId === cand.id) {
        myLastIdx = i;
        break;
      }
    }
    const mySpeechText = myLastIdx >= 0 ? String(transcript[myLastIdx].text || '') : '';
    const later = myLastIdx >= 0 ? transcript.slice(myLastIdx + 1) : [];
    if (!later.length) continue;

    // 3a. Real Sheriff or Detective counter-claiming a late impostor
    if (cand.role === 'sheriff' || cand.role === 'detective') {
      const re = cand.role === 'sheriff' ? SHERIFF_CLAIM_RE : DET_CLAIM_RE;
      const fake = later.find((e) => e.speakerId !== cand.id && claimsRoleInText(e.text, re));
      if (fake && !mySpeechText.includes(fake.speakerName)) {
        return {
          player: cand,
          kind: 'add_clue',
          fromName: fake.speakerName,
          triggerText: fake.text,
          clueText: `我是真${ROLES[cand.role].name}，${fake.speakerName}刚才是悍跳假货`,
          reason: `${cand.name}对跳拆穿${fake.speakerName}假身份`
        };
      }
    }

    // 3b. Direct room-sighting contradiction against a later speaker
    const contradictions = detectTranscriptContradictions(cand, engine);
    const freshContra = contradictions.find(
      (c) =>
        later.some((e) => e.speakerName === c.targetName) &&
        !(mySpeechText.includes(c.targetName) && mySpeechText.includes(c.seenRoom))
    );
    if (freshContra) {
      const srcEntry = later.find((e) => e.speakerName === freshContra.targetName);
      return {
        player: cand,
        kind: 'add_clue',
        fromName: freshContra.targetName,
        triggerText: srcEntry?.text || '',
        clueText: freshContra.text,
        reason: `${cand.name}补充针对${freshContra.targetName}的路线矛盾线索`
      };
    }
  }

  return null;
}

export class ManorMeetingBrain {
  constructor() {
    this.prefetchCache = new Map();
    this.activeStreamAbort = null;
  }

  clearPrefetch(playerId = null) {
    if (playerId) {
      const entry = this.prefetchCache.get(playerId);
      if (entry) {
        entry.aborted = true;
        entry.onPartial = null;
        try {
          entry.abortController?.abort();
        } catch {
          // ignore
        }
        this.prefetchCache.delete(playerId);
      }
      return;
    }
    if (this.activeStreamAbort) {
      try {
        this.activeStreamAbort.abort();
      } catch {
        // ignore
      }
      this.activeStreamAbort = null;
    }
    for (const entry of this.prefetchCache.values()) {
      entry.aborted = true;
      entry.onPartial = null;
      try {
        entry.abortController?.abort();
      } catch {
        // ignore
      }
    }
    this.prefetchCache.clear();
  }

  prefetchSpeaker(player, engine) {
    if (!player?.isAI || !engine.meeting) return;
    const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
    if (!hasValidLlmConfig(cfg)) return;

    const sessionToken = engine.meeting.sessionToken || `${engine.matchSeq || 0}:${engine.meetingSeq || 0}`;
    const tLen = engine.meeting.transcript.length;
    const whisperAt = player.coachWhisper?.at || 0;

    // Reuse identical in-flight/ready prefetch; otherwise enforce at most ONE prefetched speaker at a time.
    const existing = this.prefetchCache.get(player.id);
    if (
      existing &&
      !existing.aborted &&
      existing.sessionToken === sessionToken &&
      existing.transcriptLen === tLen &&
      existing.whisperAt === whisperAt
    ) {
      return;
    }
    this.clearPrefetch();

    const aliveOthers = engine.players
      .filter((p) => p.alive && p.id !== player.id)
      .map((p) => p.name);
    const ctx = buildCompactContext(player, engine, aliveOthers, null, 'speech');
    const sysPrompt = buildSpeechSystemPrompt(player, engine);
    const fallback = this.runLocalDebate(player, engine, aliveOthers);
    const abortController = new AbortController();

    const entry = {
      playerId: player.id,
      sessionToken,
      transcriptLen: tLen,
      whisperAt,
      latestPreview: '',
      onPartial: null,
      aborted: false,
      abortController,
      promise: null
    };

    entry.promise = streamChatCompletion(
      cfg,
      [
        { role: 'system', content: sysPrompt },
        { role: 'user', content: ctx }
      ],
      {
        maxTokens: 320,
        temperature: 0.45,
        timeoutMs: MEETING_SPEECH_TIMEOUT_MS,
        signal: abortController.signal,
        onDelta: (_delta, full) => {
          if (entry.aborted) return;
          const preview = extractSafeLiveSpeechPreview(full, player, engine);
          if (preview && preview !== entry.latestPreview) {
            entry.latestPreview = preview;
            if (typeof entry.onPartial === 'function') {
              entry.onPartial(preview);
            }
          }
        }
      }
    )
      .then(({ content, firstTokenMs, totalMs }) => {
        if (entry.aborted) {
          return { ...fallback, latencyMs: 1, source: 'local', aborted: true };
        }
        if (!String(content || '').trim()) {
          console.warn(`[LLM-PREFETCH-EMPTY] ${player.name} (${totalMs || 0}ms)`);
          return { ...fallback, latencyMs: totalMs || 1, source: 'local' };
        }
        return finalizeLlmSpeech(content, player, engine, fallback, firstTokenMs || totalMs);
      })
      .catch((err) => {
        if (entry.aborted) {
          return { ...fallback, latencyMs: 1, source: 'local', aborted: true };
        }
        console.warn(`[LLM-PREFETCH-ERR] ${player.name}: ${String(err?.message || err || 'unknown').slice(0, 120)}`);
        return { ...fallback, latencyMs: 1, source: 'local' };
      });

    this.prefetchCache.set(player.id, entry);
  }

  async generateSpeechStream(player, engine, onPartial = () => {}, options = {}) {
    const followUp = options?.followUp || null;
    const aliveOthers = engine.players
      .filter((p) => p.alive && p.id !== player.id)
      .map((p) => p.name);
    const fallback = followUp
      ? this.runLocalFollowUp(player, engine, aliveOthers, followUp)
      : this.runLocalDebate(player, engine, aliveOthers);
    const sessionToken = engine.meeting?.sessionToken || `${engine.matchSeq || 0}:${engine.meetingSeq || 0}`;

    if (!followUp) {
      const cached = this.prefetchCache.get(player.id);
      this.prefetchCache.delete(player.id);
      if (
        cached &&
        !cached.aborted &&
        cached.sessionToken === sessionToken &&
        cached.transcriptLen === engine.meeting.transcript.length &&
        cached.whisperAt === (player.coachWhisper?.at || 0)
      ) {
        // Hand off live stream callback: push any already-safe sentence immediately, then continue streaming!
        cached.onPartial = onPartial;
        this.activeStreamAbort = cached.abortController || null;
        if (cached.latestPreview) {
          onPartial(cached.latestPreview);
        }
        const res = await cached.promise;
        cached.onPartial = null;
        if (this.activeStreamAbort === cached.abortController) this.activeStreamAbort = null;
        if (!cached.aborted && res?.speech && res.speech !== cached.latestPreview) {
          onPartial(res.speech);
        }
        return res;
      }
      if (cached && !cached.aborted) {
        cached.aborted = true;
        cached.onPartial = null;
        try {
          cached.abortController?.abort();
        } catch {
          // ignore
        }
      }
    }

    const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
    if (!hasValidLlmConfig(cfg)) {
      onPartial(fallback.speech);
      return { ...fallback, latencyMs: 1, source: 'local' };
    }

    const ctx = buildCompactContext(player, engine, aliveOthers, followUp, 'speech');
    const sysPrompt = buildSpeechSystemPrompt(player, engine);
    const streamAbort = new AbortController();
    this.activeStreamAbort = streamAbort;
    let lastPublishedPreview = '';
    try {
      const { content, firstTokenMs, totalMs } = await streamChatCompletion(
        cfg,
        [
          { role: 'system', content: sysPrompt },
          { role: 'user', content: ctx }
        ],
        {
          maxTokens: followUp ? 320 : 340,
          temperature: 0.45,
          timeoutMs: MEETING_SPEECH_TIMEOUT_MS,
          signal: streamAbort.signal,
          onDelta: (_delta, full) => {
            if (streamAbort.signal.aborted) return;
            const preview = extractSafeLiveSpeechPreview(full, player, engine);
            if (preview && preview !== lastPublishedPreview) {
              lastPublishedPreview = preview;
              onPartial(preview);
            }
          }
        }
      );
      if (this.activeStreamAbort === streamAbort) this.activeStreamAbort = null;
      if (streamAbort.signal.aborted) {
        return { ...fallback, latencyMs: 1, source: 'local', aborted: true };
      }
      if (!String(content || '').trim()) {
        console.warn(`[LLM-SPEECH-EMPTY] ${player.name} (${totalMs || 0}ms)`);
        onPartial(fallback.speech);
        return { ...fallback, latencyMs: totalMs || 1, source: 'local' };
      }
      const finalRes = finalizeLlmSpeech(content, player, engine, fallback, firstTokenMs || totalMs);
      if (finalRes.speech !== lastPublishedPreview) {
        onPartial(finalRes.speech);
      }
      return finalRes;
    } catch (err) {
      console.warn(`[LLM-SPEECH-ERR] ${player.name}: ${String(err?.message || err || 'unknown').slice(0, 120)}`);
      onPartial(fallback.speech);
      return { ...fallback, latencyMs: 1, source: 'local' };
    }
  }

  async decideAllVotesParallel(aliveAIs, engine, onDecision = null) {
    const notify = (dec) => {
      if (typeof onDecision === 'function') onDecision(dec);
      return dec;
    };
    const tasks = aliveAIs.map(async (player) => {
      const aliveOthers = engine.players
        .filter((p) => p.alive && p.id !== player.id)
        .map((p) => p.name);
      const fallback = this.decideLocalVoteDetailed(player, engine, aliveOthers);
      const fallbackName = fallback.targetName;
      const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
      const hint = parseCoachVoteHint(player.coachWhisper, aliveOthers);

      if (!hasValidLlmConfig(cfg) || hint.pushTarget || hint.forceSkip) {
        return notify({
          playerId: player.id,
          targetName: fallbackName,
          reasonMeta: fallback.reasonMeta,
          latencyMs: 1,
          source: 'local'
        });
      }

      const ctx = buildCompactContext(player, engine, aliveOthers, null, 'vote');
      const voteSysPrompt = buildVoteSystemPrompt(player, engine);
      try {
        const { content, latencyMs } = await fastSingleCompletion(
          cfg,
          [
            { role: 'system', content: voteSysPrompt },
            { role: 'user', content: ctx }
          ],
          { maxTokens: 100, temperature: 0.15, timeoutMs: FAST_VOTE_TIMEOUT_MS }
        );
        const clean = String(content || '').trim();
        const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const ballot = clean.match(/投票\s*[:：]\s*([^\n]+)/)?.[1];
        const voteLine = ballot || lines.at(-1) || '';
        const llmReasonLine = lines.length > 1 ? lines.slice(0, -1).join(' ') : '';
        // A ballot followed by a parenthetical reason is still a single choice.
        const choice = ballot?.match(/^(skip|弃票|\d+号?)(?=\s*(?:$|[（(，,。.;；：:!！]))/i)?.[1];
        let targetName;
        if (choice && /^(skip|弃票)$/i.test(choice)) {
          targetName = 'skip';
        } else if (choice) {
          const seat = choice.endsWith('号') ? choice : `${choice}号`;
          targetName = aliveOthers.includes(seat) ? seat : fallbackName;
        } else {
          targetName = matchNameOrSeat(voteLine, aliveOthers) || (/skip|弃票/i.test(voteLine) ? 'skip' : fallbackName);
        }
        let reasonMeta = { kind: 'llm_unlinked', llmReason: llmReasonLine };

        if (targetName === hint.avoidTarget) {
          targetName = fallbackName;
          reasonMeta = {
            kind: 'coach_whisper_avoid',
            text: String(player.coachWhisper?.text || ''),
            avoided: hint.avoidTarget
          };
        }
        // Guard against LLM Ducks accidentally friendly-firing an unexposed Duck teammate
        if (isDuckRole(player.role) && targetName !== 'skip') {
          const isMate = engine.players.some((p) => p.name === targetName && p.id !== player.id && isDuckRole(p.role));
          if (isMate) {
            let mateHeat = 0;
            for (const entry of engine.meeting?.transcript || []) {
              mateHeat += extractAccusedTargets(entry.text, [targetName]).get(targetName) || 0;
            }
            if (mateHeat < 65) {
              targetName = fallbackName;
              reasonMeta = { kind: 'guard_override' };
            }
          }
        }
        // Guard against Good LLM accidentally voting an innocent seat it personally spotted as a Morphling twin
        if (
          ROLES[player.role].faction === 'goose' &&
          targetName !== 'skip' &&
          player.ai?.spottedFakeOf?.has(targetName) &&
          !(player.hardClues || []).some((c) => c.target === targetName && /当面变身|现出真身/.test(c.text))
        ) {
          targetName = fallbackName;
          reasonMeta = { kind: 'guard_override' };
        }
        // Guard against Good/Duck/Pelican throwing the match by voting out a Dodo baiter without hard kill/vent/blood proof!
        if (player.role !== 'dodo' && targetName !== 'skip' && isDodoEnabledInRoom(engine)) {
          const { blatant: blatantDodos, warned: warnedDodos } = detectPublicDodoBaits(engine, aliveOthers);
          const isRound1DodoCaution =
            isDodoEnabledInRoom(engine) && (engine.meeting?.round || 1) === 1 && aliveOthers.length >= 5;
          const hasHardProofOnTarget = (player.hardClues || []).some(
            (c) => c.target === targetName && c.score >= 95
          );
          if (
            !hasHardProofOnTarget &&
            (blatantDodos.has(targetName) || (isRound1DodoCaution && warnedDodos.has(targetName)))
          ) {
            targetName = fallbackName;
            reasonMeta = { kind: 'guard_override' };
          }
        }

        // Only link a transcript speech as causal when the LLM's own written rationale explicitly cites that speaker!
        if (reasonMeta.kind === 'llm_unlinked' && llmReasonLine) {
          const cited = (engine.meeting?.transcript || []).find((entry) => {
            if (entry.speakerId === player.id || !llmReasonLine.includes(entry.speakerName)) return false;
            if (targetName !== 'skip') {
              return (extractAccusedTargets(entry.text, [targetName]).get(targetName) || 0) >= 20;
            }
            return /呆呆鸟|变形鸭顶包|先弃票|先skip|证据不足/.test(entry.text);
          });
          if (cited) {
            reasonMeta = { kind: 'speech', speakerName: cited.speakerName, text: cited.text };
          }
        }

        return notify({ playerId: player.id, targetName, reasonMeta, latencyMs, source: 'llm' });
      } catch {
        return notify({
          playerId: player.id,
          targetName: fallbackName,
          reasonMeta: fallback.reasonMeta,
          latencyMs: 1,
          source: 'local'
        });
      }
    });

    return Promise.all(tasks);
  }

  decideLocalVote(player, engine, aliveOthers) {
    return this.decideLocalVoteDetailed(player, engine, aliveOthers).targetName;
  }

  decideLocalVoteDetailed(player, engine, aliveOthers) {
    const meeting = engine.meeting;
    const role = player.role;

    // Respect Coach's per-round secret whisper with highest priority!
    const hint = parseCoachVoteHint(player.coachWhisper, aliveOthers);
    if (hint.pushTarget) {
      return {
        targetName: hint.pushTarget,
        reasonMeta: {
          kind: 'coach_whisper',
          text: String(player.coachWhisper?.text || ''),
          mode: 'push',
          targetName: hint.pushTarget
        }
      };
    }
    if (hint.forceSkip) {
      return {
        targetName: 'skip',
        reasonMeta: {
          kind: 'coach_whisper',
          text: String(player.coachWhisper?.text || ''),
          mode: 'skip',
          targetName: 'skip'
        }
      };
    }

    const duckMates =
      isDuckRole(role)
        ? engine.players.filter((p) => isDuckRole(p.role) && p.id !== player.id).map((p) => p.name)
        : [];

    const crowdHeat = new Map();
    const topHeatSource = new Map();
    const dodoEnabled = isDodoEnabledInRoom(engine);
    const { blatant: publicDodos, warned: warnedDodos } = detectPublicDodoBaits(engine, aliveOthers);
    const isRound1DodoCaution =
      dodoEnabled && (meeting.round || 1) === 1 && aliveOthers.length >= 5;
    const dodoNames = new Set(dodoEnabled ? (isRound1DodoCaution ? warnedDodos : publicDodos) : []);
    if (hint.avoidTarget) dodoNames.add(hint.avoidTarget);

    for (const entry of meeting.transcript) {
      if (dodoEnabled && (BLATANT_DODO_BAIT_RE.test(entry.text) || /投我/.test(entry.text))) {
        dodoNames.add(entry.speakerName);
      }
      const targets = aliveOthers.filter((c) => c !== entry.speakerName);
      const accused = extractAccusedTargets(entry.text, targets);
      for (const [candidate, weight] of accused.entries()) {
        crowdHeat.set(candidate, (crowdHeat.get(candidate) || 0) + weight);
        const prevTop = topHeatSource.get(candidate);
        if (entry.speakerId !== player.id && (!prevTop || weight > prevTop.weight)) {
          topHeatSource.set(candidate, { weight, speakerName: entry.speakerName, text: entry.text });
        }
      }
    }

    if (role === 'dodo') {
      return {
        targetName: Math.random() < 0.5 ? 'skip' : aliveOthers.find((n) => n !== hint.avoidTarget) || 'skip',
        reasonMeta: { kind: 'internal' }
      };
    }

    if (role === 'pelican') {
      const targets = aliveOthers.filter((n) => n !== hint.avoidTarget && !dodoNames.has(n));
      const hot = targets.sort((a, b) => (crowdHeat.get(b) || 0) - (crowdHeat.get(a) || 0))[0];
      const src = hot && (crowdHeat.get(hot) || 0) > 0 ? topHeatSource.get(hot) : null;
      return {
        targetName: hot || 'skip',
        reasonMeta: src ? { kind: 'speech', speakerName: src.speakerName, text: src.text } : { kind: 'internal' }
      };
    }

    if (isDuckRole(role)) {
      const targets = aliveOthers.filter((n) => !duckMates.includes(n) && n !== hint.avoidTarget && !dodoNames.has(n));
      const hot = targets.sort((a, b) => (crowdHeat.get(b) || 0) - (crowdHeat.get(a) || 0))[0];
      const src = hot && (crowdHeat.get(hot) || 0) > 0 ? topHeatSource.get(hot) : null;
      return {
        targetName: hot || 'skip',
        reasonMeta: src ? { kind: 'speech', speakerName: src.speakerName, text: src.text } : { kind: 'internal' }
      };
    }

    const isFramedByTwin = (targetName) => {
      if (!targetName || !player.ai?.spottedFakeOf?.has(targetName)) return false;
      const hardPool = [...(player.hardClues || []), ...(player.clues || [])].filter(
        (c) => c.target === targetName && c.score >= 65
      );
      return !hardPool.some((c) => /当面变身|现出真身/.test(c.text));
    };

    // Eyewitness hard proof (kill / vent / swallow / morph / blood >= 95) is NEVER overridden by bait talk (Dodo cannot kill/vent/swallow!).
    const hardWitness = player.getTopHardSuspect(aliveOthers, 95);
    if (hardWitness && hardWitness !== hint.avoidTarget && !isFramedByTwin(hardWitness)) {
      return { targetName: hardWitness, reasonMeta: { kind: 'personal_evidence' } };
    }

    const hard = player.getTopHardSuspect(aliveOthers);
    if (hard && !dodoNames.has(hard) && !isFramedByTwin(hard)) {
      return { targetName: hard, reasonMeta: { kind: 'personal_evidence' } };
    }

    // Real Sheriff / Detective cross-check: expose armed Pelican killer OR any fake role claimer!
    if (role === 'sheriff') {
      for (const entry of meeting.transcript) {
        const armed = witnessedPelicanKiller(entry.text, aliveOthers);
        if (armed && !dodoNames.has(armed)) {
          return { targetName: armed, reasonMeta: { kind: 'speech', speakerName: entry.speakerName, text: entry.text } };
        }
        if (
          entry.speakerId !== player.id &&
          aliveOthers.includes(entry.speakerName) &&
          !dodoNames.has(entry.speakerName) &&
          claimsRoleInText(entry.text, SHERIFF_CLAIM_RE)
        ) {
          return {
            targetName: entry.speakerName,
            reasonMeta: { kind: 'speech', speakerName: entry.speakerName, text: entry.text }
          };
        }
      }
    }
    if (role === 'detective') {
      const fakeEntry = meeting.transcript.find(
        (entry) =>
          entry.speakerId !== player.id &&
          aliveOthers.includes(entry.speakerName) &&
          !dodoNames.has(entry.speakerName) &&
          claimsRoleInText(entry.text, DET_CLAIM_RE)
      );
      if (fakeEntry) {
        return {
          targetName: fakeEntry.speakerName,
          reasonMeta: { kind: 'speech', speakerName: fakeEntry.speakerName, text: fakeEntry.text }
        };
      }
    }

    // Silenced accuser check: if Round N accuser just got murdered in Round N+1, vote their target!
    const { silencedAlerts } = buildPriorRoundsSummary(player, engine, aliveOthers);
    const silencedTarget = silencedAlerts.find((a) => !dodoNames.has(a.target))?.target;
    if (silencedTarget) return { targetName: silencedTarget, reasonMeta: { kind: 'prior_round' } };

    // Auto-detected route lie caught in transcript -> immediate high-confidence vote!
    const caughtLiar = detectTranscriptContradictions(player, engine).find(
      (c) => aliveOthers.includes(c.targetName) && !dodoNames.has(c.targetName)
    );
    if (caughtLiar) {
      const liarEntry = meeting.transcript.find((e) => e.speakerName === caughtLiar.targetName);
      return {
        targetName: caughtLiar.targetName,
        reasonMeta: liarEntry
          ? { kind: 'speech', speakerName: liarEntry.speakerName, text: liarEntry.text }
          : { kind: 'personal_evidence' }
      };
    }

    // 3-player endgame buddy-pair lock: NEVER split-vote against your corroborated walking buddy!
    const buddies = getAlibiPartners(player, engine, aliveOthers);
    if (aliveOthers.length === 2 && buddies.length === 1) {
      const outsider = aliveOthers.find((n) => n !== buddies[0]);
      if (outsider && !dodoNames.has(outsider)) {
        return { targetName: outsider, reasonMeta: { kind: 'internal' } };
      }
    }

    // Honor own declared vote in speech unless someone else clearly overtook with hard proof
    const myEntries = meeting.transcript.filter((t) => t.speakerId === player.id);
    const myDeclared = myEntries.length
      ? extractDeclaredVote(myEntries[myEntries.length - 1].text, aliveOthers)
      : null;
    if (myDeclared && !dodoNames.has(myDeclared) && !buddies.includes(myDeclared)) {
      return { targetName: myDeclared, reasonMeta: { kind: 'self_declared' } };
    }

    // Morphling twin protection: if we or the table witnessed TWO copies of X (or fake X),
    // avoid blindly ejecting the framed innocent X!
    const twinProtected = new Set(player.ai.spottedFakeOf || []);
    for (const entry of meeting.transcript) {
      for (const name of aliveOthers) {
        const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        if (new RegExp(`(?:两个|双|假冒|冒充|顶着)${esc}|假${esc}`).test(entry.text)) {
          twinProtected.add(name);
        }
      }
    }

    const baseThreshold = isRound1DodoCaution ? 44 : 26;
    let best = 'skip';
    let bestScore = baseThreshold;
    for (const name of aliveOthers) {
      if (dodoNames.has(name)) continue;
      if (isFramedByTwin(name)) continue;
      const buddyPenalty = buddies.includes(name) ? -35 : 0;
      const twinPenalty = twinProtected.has(name) ? -55 : 0;
      const total = (player.suspectScores.get(name) || 0) + (crowdHeat.get(name) || 0) + buddyPenalty + twinPenalty;
      if (total > bestScore) {
        bestScore = total;
        best = name;
      }
    }
    if (best !== 'skip') {
      const personalOnly =
        (player.suspectScores.get(best) || 0) +
        (buddies.includes(best) ? -35 : 0) +
        (twinProtected.has(best) ? -55 : 0);
      const heat = crowdHeat.get(best) || 0;
      const src = heat > 0 && personalOnly <= baseThreshold ? topHeatSource.get(best) : null;
      return {
        targetName: best,
        reasonMeta: src ? { kind: 'speech', speakerName: src.speakerName, text: src.text } : { kind: 'personal_evidence' }
      };
    }
    if (hint.avoidTarget) {
      return {
        targetName: 'skip',
        reasonMeta: {
          kind: 'coach_whisper_avoid',
          text: String(player.coachWhisper?.text || ''),
          avoided: hint.avoidTarget
        }
      };
    }
    return { targetName: 'skip', reasonMeta: { kind: 'internal' } };
  }

  runLocalDebate(player, engine, aliveOthers) {
    const meeting = engine.meeting;
    const role = player.role;
    const myRoute = player.ai.roomHistory.slice(-4).join('→') || '红毯宴会厅';
    const recentSighting = [...(player.ai.sightings || [])]
      .reverse()
      .find((s) => aliveOthers.includes(s.name));
    const sightText = recentSighting ? `，在${recentSighting.room}碰见过${recentSighting.name}` : '';
    const hint = parseCoachVoteHint(player.coachWhisper, aliveOthers);

    if (hint.pushTarget) {
      return {
        thought: `执行耳麦指示，把焦点集中到${hint.pushTarget}身上`,
        speech: `我这轮走的是${myRoute}${sightText}。结合刚才的动线来看，${hint.pushTarget}的行踪破绽最大，这轮我直接出${hint.pushTarget}。`
      };
    }
    if (hint.forceSkip) {
      return { thought: '这轮保留判断', speech: `我走${myRoute}${sightText}。这轮我先弃票。` };
    }
    if (hint.avoidTarget) {
      return {
        thought: `牢记耳麦提醒，先拦住大家别投${hint.avoidTarget}`,
        speech: `我这轮路线是${myRoute}${sightText}。先提醒一下，${hint.avoidTarget}很可能是陷阱或者呆呆鸟，这轮先别投${hint.avoidTarget}，听听其他号位怎么说。`
      };
    }

    const hardSuspect = player.getTopHardSuspect(aliveOthers);
    const topSuspect = hardSuspect || player.getTopSuspectName(aliveOthers);
    const trusted = player.getMostTrustedName(aliveOthers);
    const duckMates =
      isDuckRole(role)
        ? engine.players.filter((p) => isDuckRole(p.role) && p.id !== player.id).map((p) => p.name)
        : [];

    const accuserEntry = [...meeting.transcript]
      .reverse()
      .find(t => t.speakerName !== player.name && extractAccusedTargets(t.text, [player.name]).has(player.name));

    // Find the strongest accusation already made on the table (hard eyewitness proof outweighs a bare counter-push!)
    const tableAccuse = [...meeting.transcript]
      .reverse()
      .map((t) => {
        const candidates = aliveOthers.filter(n => n !== t.speakerName);
        const hits = extractAccusedTargets(t.text, candidates);
        const tgt = extractDeclaredVote(t.text, candidates) || [...hits.keys()][0];
        if (!tgt) return null;
        const weight = hits.get(tgt) || 20;
        return { accuser: t.speakerName, target: tgt, weight };
      })
      .filter(Boolean)
      .sort((a, b) => b.weight - a.weight)[0] || null;

    if (role === 'dodo') {
      const baitRoom = player.ai.playbook?.baitRoom || meeting.location;
      if (meeting.reason === 'body' && meeting.reporterName === player.name) {
        if (meeting.deathCause === 'bomb') {
          return {
            thought: `报炸弹尸体装作心虚炸弹王骗票`,
            speech: `真不是我埋的弹！我刚在${meeting.location}贴近过${meeting.victimName}，路线我也记乱了，千万别把我当炸弹王投了！`
          };
        }
        return {
          thought: `报尸装作刀中加拿大自动报警骗票`,
          speech: `真不是我刀的${meeting.victimName}！我刚路过${meeting.location}不知道怎么突然就自动报警了，路线我也记乱了，千万别以为他加拿大就投我！`
        };
      }
      if (accuserEntry) {
        return {
          thought: `装心虚骗票`,
          speech: `${accuserEntry.speakerName}别乱踩，我刚路过${meeting.location}就走了，路线记不清，真不是我。`
        };
      }
      return {
        thought: `报含糊路线钓鱼`,
        speech: `我在${baitRoom}晃着没咋做任务，路过${meeting.location}绕开了，先弃票。`
      };
    }

    if (role === 'pelican') {
      const target = (tableAccuse && tableAccuse.target) || aliveOthers[0] || 'skip';
      if (accuserEntry) {
        return {
          thought: `藏身份反打${accuserEntry.speakerName}`,
          speech: `${accuserEntry.speakerName}别乱泼脏水，我走${myRoute}很干净，反手投${accuserEntry.speakerName}。`
        };
      }
      if (!meeting.transcript.length) {
        return {
          thought: `先手带节奏盯${target}`,
          speech: `我走${myRoute}${sightText}。刚才${target}动线有点怪，先听${target}报路线。`
        };
      }
      return {
        thought: `顺水推舟跟票${target}`,
        speech: `我走${myRoute}${sightText}。听下来${target}破绽最大，我投${target}。`
      };
    }

    const queue = meeting.speakerQueue || [];
    const myQIdx = queue.indexOf(player.id);
    const remainingAfterMe = (myQIdx >= 0 ? queue.slice(myQIdx + 1) : [])
      .map((id) => engine.players.find((p) => p.id === id && p.alive)?.name)
      .filter(Boolean);

    if (isDuckRole(role)) {
      const fakeRoute = player.ai.playbook?.fakeRoute?.join('→') || myRoute;
      const nonDucks = aliveOthers.filter((n) => !duckMates.includes(n));
      const scapegoat =
        (accuserEntry && nonDucks.includes(accuserEntry.speakerName) ? accuserEntry.speakerName : null) ||
        (tableAccuse && nonDucks.includes(tableAccuse.target) ? tableAccuse.target : null) ||
        nonDucks[Math.floor(Math.random() * nonDucks.length)] ||
        'skip';

      if (meeting.reporterName === player.name && meeting.canadianTrigger) {
        return {
          thought: `自爆甩锅给${scapegoat}`,
          speech: `我在${meeting.location}发现${meeting.victimName}倒了，刚瞄见${scapegoat}跑开，${
            remainingAfterMe.includes(scapegoat) ? `听${scapegoat}解释` : `我直接投${scapegoat}`
          }。`
        };
      }
      if (accuserEntry) {
        return {
          thought: `反打${accuserEntry.speakerName}`,
          speech: `我走${fakeRoute}正常清任务，${accuserEntry.speakerName}急着踩我才可疑，我反投${accuserEntry.speakerName}。`
        };
      }
      if (tableAccuse && nonDucks.includes(tableAccuse.target)) {
        return {
          thought: `顺势跟踩${tableAccuse.target}`,
          speech: `我走${fakeRoute}没见异常。同意${tableAccuse.accuser}，${tableAccuse.target}讲不清，我跟投${tableAccuse.target}。`
        };
      }
      return {
        thought: `甩锅${scapegoat}`,
        speech: remainingAfterMe.includes(scapegoat)
          ? `我走${fakeRoute}做任务。刚才${scapegoat}动线怪怪的，先听${scapegoat}报位置。`
          : `我走${fakeRoute}做任务。刚才${scapegoat}动线怪怪的，我这轮投${scapegoat}。`
      };
    }

    // Good Geese: Auto-caught route contradiction in transcript
    const liar = detectTranscriptContradictions(player, engine).find((c) => aliveOthers.includes(c.targetName));
    if (liar) {
      const sheriffClaim = role === 'sheriff' ? '我警长，' : '';
      return {
        thought: `${liar.targetName}撒谎，直出`,
        speech: `${sheriffClaim}${liar.targetName}报假路线，我在${liar.seenRoom}见过他！这轮出${liar.targetName}。`
      };
    }

    if (hardSuspect && aliveOthers.includes(hardSuspect)) {
      const hardPool = [...(player.hardClues || []), ...player.clues]
        .filter((c) => c.target === hardSuspect && c.score >= 65)
        .sort((a, b) => b.score - a.score);
      if (
        player.ai?.spottedFakeOf?.has(hardSuspect) &&
        !hardPool.some((c) => /当面变身|现出真身/.test(c.text))
      ) {
        return {
          thought: `撞见过两个${hardSuspect}，刚才动手的是变形鸭嫁祸`,
          speech: `注意！虽然我看见“${hardSuspect}”动手，但我亲眼撞见过两个${hardSuspect}！那是变形鸭顶包嫁祸，千万别投真${hardSuspect}！`
        };
      }
      const rawClue = hardPool[0]?.text || '';
      const sheriffClaim = role === 'sheriff' ? '我警长，' : '';
      if (rawClue.includes('人群混刀')) {
        return {
          thought: `混刀铁证直出${hardSuspect}`,
          speech: `${sheriffClaim}我${stackWitnessStatement(rawClue)}！铁票出${hardSuspect}。`
        };
      }
      const cleanClue = rawClue
        .replace(/^[\p{Extended_Pictographic}\uFE0F\s]+/u, '')
        .replace(/[（(][^（）()]{5,}[）)]\s*$/, '')
        .split(/[！!。]/)[0]
        .replace(/[！!。，,]+$/, '')
        .trim();
      const lead = /^我/.test(cleanClue)
        ? cleanClue.replace(/^我\s*[（(]警长[）)]/, '我警长，')
        : `${sheriffClaim}${/^侦探/.test(cleanClue) ? '我是' : '我'}${cleanClue}`;
      return {
        thought: `铁证直出${hardSuspect}`,
        speech: `${lead}！铁票出${hardSuspect}。`
      };
    }

    const twinClue = (player.hardClues || []).find((c) => /同屏亲眼看见两个|假冒我|撞见.*冒充/.test(c.text));
    if (twinClue) {
      const cleanTwin = twinClue.text.replace(/^🚨\s*/, '').split('！')[0];
      return {
        thought: `通报发现变形鸭分身防嫁祸`,
        speech: `注意场上有变形鸭！我${cleanTwin}，千万别被顶包嫁祸骗投错了！`
      };
    }

    // Real Sheriff cross-check: expose armed Duck who knifed a Pelican OR fake-claimed Sheriff!
    if (role === 'sheriff') {
      const armedMatch = meeting.transcript
        .map(t => witnessedPelicanKiller(t.text, aliveOthers))
        .find(Boolean);
      if (armedMatch) {
        return {
          thought: `证人指认${armedMatch}带刀，我要核实这条线索`,
          speech: `我才是真警长。有人看见${armedMatch}带刀杀鹈鹕，按这条证词我投${armedMatch}。`
        };
      }
      const fakeSheriff = meeting.transcript.find(
        (t) =>
          t.speakerId !== player.id &&
          aliveOthers.includes(t.speakerName) &&
          claimsRoleInText(t.text, SHERIFF_CLAIM_RE)
      )?.speakerName;
      if (fakeSheriff) {
        return {
          thought: `我是唯一真警长，${fakeSheriff}悍跳必是坏鸭`,
          speech: `我才是真警长！${fakeSheriff}假跳警长铁坏鸭，这轮全票出${fakeSheriff}！`
        };
      }
    }
    if (role === 'detective') {
      const fakeDet = meeting.transcript.find(
        (t) =>
          t.speakerId !== player.id &&
          aliveOthers.includes(t.speakerName) &&
          claimsRoleInText(t.text, DET_CLAIM_RE)
      )?.speakerName;
      if (fakeDet) {
        return {
          thought: `我是唯一真侦探，${fakeDet}假冒侦探必在撒谎`,
          speech: `我才是真侦探！${fakeDet}悍跳假侦探发假消息，铁坏人，这轮全票出${fakeDet}！`
        };
      }
    }

    // Pelican killed & belly victims popped out -> NEVER call it a crowd stack-kill ("混刀")!
    const pelicanRescueClue = (player.hardClues || []).find((c) =>
      /被鹈鹕.*救出来复活|刀死了鹈鹕.*救出复活|亲手刀掉了鹈鹕|肚子里逃出复活/.test(c.text)
    );
    if (pelicanRescueClue) {
      const txt = pelicanRescueClue.text;
      if (txt.includes('亲手刀掉了鹈鹕')) {
        const m = txt.match(/在「([^」]+)」亲手刀掉了鹈鹕\(([^)]+)\)，把肚子里的([^救]+)救出来/);
        return {
          thought: '表明警长身份，说清刚刀死鹈鹕救人不是混刀',
          speech: m
            ? `我警长，刚在${m[1]}是我刀死鹈鹕${m[2]}把${m[3]}救出来的，不是混刀！${m[3]}能作证。`
            : `我警长，刚才是我刀死鹈鹕把肚子里的人救出来的，不是混刀！`
        };
      }
      if (txt.includes('我刚才被鹈鹕')) {
        const peliName = txt.match(/被鹈鹕\(([^)]+)\)/)?.[1] || meeting.victimName || '鹈鹕';
        const killerName = txt.match(/在「[^」]+」(\d+号)干掉了/)?.[1] || '';
        const killerAlive = killerName && aliveOthers.includes(killerName);
        return {
          thought: `说明刚从鹈鹕${peliName}肚子里被救出来，不是混刀`,
          speech: killerAlive
            ? `倒地的${peliName}是鹈鹕！我刚被${killerName}刀死${peliName}从肚子里救出来，不是混刀。${killerName}带刀，${
                remainingAfterMe.includes(killerName) ? `听${killerName}报是不是警长` : `核实${killerName}是不是警长`
              }。`
            : `倒地的${peliName}是鹈鹕！我刚从它肚子里被救出来，绝不是混刀。`
        };
      }
      const mWit = txt.match(/(\d+号)\s*在「([^」]+)」刀死了鹈鹕\s*(\d+号)，肚子里救出复活了\s*([^！（(]+)/);
      if (mWit) {
        const [, kName, room, peliName, freedStr] = mWit;
        const kAlive = aliveOthers.includes(kName);
        return {
          thought: `说清亲眼看见刀死鹈鹕救出${freedStr}，绝非混刀`,
          speech: kAlive
            ? `刚在${room}亲眼看见${kName}刀死鹈鹕${peliName}蹦出${freedStr}，不是混刀！${kName}带刀，${
                remainingAfterMe.includes(kName) ? `听${kName}报是不是警长` : `核实${kName}是不是警长`
              }。`
            : `刚在${room}看见鹈鹕${peliName}被刀蹦出${freedStr}，不是混刀！`
        };
      }
      const mPop = txt.match(/在「([^」]+)」亲眼看见([^从]+)从(\d+号)肚子里逃出复活/);
      if (mPop) {
        return {
          thought: `说清${mPop[3]}是鹈鹕，${mPop[2]}是从肚子里被救出来的`,
          speech: `刚在${mPop[1]}亲眼看见${mPop[2]}从${mPop[3]}肚子里蹦出来！${mPop[3]}是鹈鹕，不是混刀。`
        };
      }
    }

    const stackClue = (player.hardClues || []).find((c) => c.text.includes('人群混刀'));
    if (stackClue) {
      return {
        thought: `锁定混刀范围`,
        speech: `我${stackWitnessStatement(stackClue.text)}，只在他们里出。`
      };
    }

    const { silencedAlerts } = buildPriorRoundsSummary(player, engine, aliveOthers);
    if (silencedAlerts.length) {
      const al = silencedAlerts[0];
      return {
        thought: `${al.target}灭口实锤`,
        speech: `上轮${al.accuser}刚铁证指认${al.target}，这轮就被灭口！我投${al.target}。`
      };
    }

    const dodoSuspect = meeting.transcript.find(
      (t) => t.speakerName !== player.name && /说漏嘴|千万别投我|忘了按报警/.test(t.text)
    );
    if (dodoSuspect) {
      return {
        thought: `防呆呆鸟${dodoSuspect.speakerName}`,
        speech: `我走${myRoute}${sightText}。${dodoSuspect.speakerName}像呆呆鸟骗票，别投他。`
      };
    }

    if (accuserEntry) {
      return {
        thought: `报清路线反驳${accuserEntry.speakerName}`,
        speech: `${accuserEntry.speakerName}盘错了，我走${myRoute}${trusted ? `，${trusted}能作证` : sightText}，先看${accuserEntry.speakerName}。`
      };
    }

    if (meeting.reporterName === player.name && meeting.reason === 'body') {
      return {
        thought: `简明报案情`,
        speech: `在${meeting.location}发现${meeting.victimName}倒地，我走${myRoute}${
          topSuspect ? `，附近${topSuspect}最可疑，听他解释` : '，大家快报位置'
        }。`
      };
    }

    const remaining = remainingAfterMe;
    const isLastSpeaker = remaining.length === 0;
    const canAskSpeak = (name) => Boolean(name && remaining.includes(name));

    if (isLastSpeaker) {
      const vote = this.decideLocalVote(player, engine, aliveOthers);
      const partner = getAlibiPartners(player, engine, aliveOthers).find(n => n !== vote);
      return {
        thought: '听完发言再定票',
        speech: `我走${myRoute}${partner ? `，和${partner}互证` : sightText}。${vote === 'skip' ? '线索不够，我先弃票' : `这轮我投${vote}`}。`
      };
    }
    if (tableAccuse) {
      const bareBellPush =
        tableAccuse.weight < 35 &&
        ((meeting.reason === 'bell' && tableAccuse.accuser === meeting.reporterName) ||
          trusted === tableAccuse.target ||
          recentSighting?.name === tableAccuse.target);
      return {
        thought: bareBellPush ? '没实锤不盲目跟票' : '听焦点对质',
        speech: canAskSpeak(tableAccuse.target)
          ? `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。先听${tableAccuse.target}怎么回${tableAccuse.accuser}。`
          : bareBellPush
            ? `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。${tableAccuse.accuser}没给实锤，别急着出${tableAccuse.target}，我先观望。`
            : `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。听下来${tableAccuse.target}嫌疑偏大，我跟投${tableAccuse.target}。`
      };
    }

    return {
      thought: '报路线等后置位',
      speech: `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。${
        topSuspect
          ? canAskSpeak(topSuspect)
            ? `${topSuspect}动线怪，先听${topSuspect}报位置。`
            : `${topSuspect}动线最可疑，这轮我投${topSuspect}。`
          : `信息不多，先听${remaining[0]}报路线。`
      }`
    };
  }

  runLocalFollowUp(player, engine, aliveOthers, followUp) {
    const role = player.role;
    const fromName = followUp?.fromName || '前面的人';
    const myRoute = (player.ai?.roomHistory || ['红毯宴会厅']).slice(-3).join('→');
    const partner = getAlibiPartners(player, engine, aliveOthers).find((n) => n !== fromName);

    if (followUp?.kind === 'add_clue' && followUp.clueText) {
      return {
        thought: `补充关键线索回应${fromName}`,
        speech: `补一句：${followUp.clueText.slice(0, 44)}，大家投票前核实清楚！`
      };
    }

    if (role === 'dodo') {
      return {
        thought: '装紧张回避问题吸引怀疑',
        speech: `${fromName}别盯我，我刚才就是顺路经过，具体几步确实记混了。`
      };
    }

    if (isDuckRole(role) || role === 'pelican') {
      const fakeRoute = (player.ai?.playbook?.fakeRoute || ['红毯宴会厅', '庄园厨房']).slice(-2).join('→');
      const scapegoat =
        fromName && aliveOthers.includes(fromName)
          ? fromName
          : aliveOthers.find((n) => !isDuckRole(engine.players.find((p) => p.name === n)?.role)) || fromName;
      return {
        thought: `反驳${fromName}的质疑，保住假路线`,
        speech: `回应${fromName}：我走的是${fakeRoute}根本没靠近尸体，${scapegoat}急着咬我才更可疑！`
      };
    }

    const hard = player.getTopHardSuspect?.(aliveOthers, 95);
    if (hard) {
      return {
        thought: `坚持亲眼铁证并回应${fromName}`,
        speech: `回应${fromName}：我走${myRoute}${partner ? `有${partner}作证` : ''}，我手里有${hard}的铁证，这轮坚持投${hard}！`
      };
    }

    if (partner) {
      return {
        thought: `用同行证人${partner}反驳${fromName}`,
        speech: `回应${fromName}：我走${myRoute}一直和${partner}碰过面，${partner}能作证，别被${fromName}带偏！`
      };
    }

    return {
      thought: `正面解释路线回应${fromName}`,
      speech: `回应${fromName}：我到现场前走的是${myRoute}，进门时就已经出事了，我没动过手，建议再核实${fromName}路线。`
    };
  }
}
