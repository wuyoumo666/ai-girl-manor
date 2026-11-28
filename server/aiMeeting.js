import {
  FAST_VOTE_TIMEOUT_MS,
  isDuckRole,
  MEETING_SPEECH_TIMEOUT_MS,
  ROLES
} from '../shared/protocol.js';
import { buildPriorRoundsSummary, detectTranscriptContradictions } from './aiMemory.js';
import {
  fastSingleCompletion,
  hasValidLlmConfig,
  streamChatCompletion
} from './fastLlm.js';

const SPEECH_SYSTEM_PROMPT = `你是《AI娘庄园·推理对决》圆桌会议里的真人开黑玩家，说话自然实在、让旁观观众一眼就能听懂你的逻辑。

【核心说话铁律】
1. 紧扣命案现场，绝不跑偏！只要握有🚨【我的永久铁证】（亲眼看谁当面刀人/人群混刀/钻密道），第一句话必须直接点出凶手或混刀嫌疑号数以及同场见证者！如果前面已有目击者指认了当面刀或人群混刀，后面发言必须围绕案发现场的嫌疑人聚焦讨论，绝不被无关的呆呆鸟带偏投错场外人！
2. 严禁报精确秒数或空谈“时间线”！不要说“十几秒前/二十几秒前/时间线对不上”，直接讲具体事实：去了哪几个房间、和几号一起走、听见哪边传来打斗惨叫、尸体在哪个房间、谁在案发房附近！（总任务条每做满4个才跳一次，绝不能靠盯进度条判真假任务！）
3. 严禁模糊指代“你/他”！多人圆桌提到任何玩家必须直呼编号（如“2号”“5号”）。
4. 禁止反复念口头禅、禁止故作惊讶、禁止尬演！不要刷“别编了”“等一下”“笑死”“卧槽”“居然”“天哪”，也不要“大家好”“我认为”“综上所述”官话，用正常聪明人开黑的平实口吻即可。
5. **极简干脆（严格 18~42 字，最多 2 句短话！）**：
   ① 报简短路线+见过谁（若有亲眼铁证/查验血手印直接放最前）；
   ② 直接表态投几号或点后置位活人发言。**严禁点【已阵亡/出局】的死人发言、补路线或投票！如果我是末置位（后面已无人发言），绝不说“先听谁说/补路线”，直接给投票结论或弃票！**
6. 阵营与特色职业策略：
   - 好人/警长/侦探：有亲眼铁证或侦探血手印直接锁凶；人群混刀只盘现场人；炸弹死因别误伤路人；被变形鸭嫁祸就叫同行队友作证。
   - 坏鸭/变形鸭/炸弹王：顺着【私密策略】简短报路线甩锅好人；**绝不主动举报队友**（除非队友已被 3+ 人铁证锁死救不回来才顺势倒钩）；绝不自曝。
   - 鹈鹕（中立独赢）：装好人挑拨互投；目击鹈鹕吞人则全员优先出鹈鹕。
   - 呆呆鸟：微微回避路线骗票，别太浮夸。
   - 有【教练绝密耳麦密令】则最高优先级执行，绝不提“教练”。

严格按两行输出（不要JSON、不要星号）：
心声：8-18字简明盘算
发言：18-42字极简干脆、一针见血的圆桌短句`;

const FAST_VOTE_SYSTEM_PROMPT = `你是《AI娘庄园》圆桌投票决策器。看完所有发言后冷静定票！
规则：
1. 若有【教练绝密耳麦密令】明确点名投几号或别投几号，最高优先级遵从！
2. 好人阵营若自己握有🚨【亲眼目睹铁证】（当面单杀/钻密道）且凶手存活，必须无条件投该凶手！
3. **言行一致**：如果自己在刚才的发言里已经明确表态“投X号/出X号”，除非后面有铁证反转，必须投你表态的那个人，绝不能嘴上说投A手滑投B！
4. **防鹈鹕拍铃消化**：如果有人主动拍紧急铃后立刻出现“无尸失踪”，拍铃者极可能是吞人后急着拍铃消化的鹈鹕，优先重锤拍铃人！
5. **残局同行互保绝不分票**：只剩 3~4 人时，绝不能和本轮与你同行互保/路线互证/明跳警长的队友互投！必须集火把落单外置位嫌疑人投出去，否则平票散会必输！
6. 如果本轮有目击者明确指认了当面刀人凶手或【人群混刀嫌疑名单】，好人只能在案发现场嫌疑人里投票（或人太多分不清时投 skip），严禁去投不在案发现场的呆呆鸟！
7. 坏鸭优先抱团投威胁最大的好人；鹈鹕挑拨互投或冲票威胁者；呆呆鸟随便投或 skip。
输出格式：先1句极简理由，最后一行只写「投票：X号」或「投票：skip」。`;

function buildCompactContext(player, engine, aliveOthers) {
  const m = engine.meeting;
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
  const hardClues = (player.hardClues || [])
    .filter((c) => (!c.target || aliveOthers.includes(c.target)) && !(c.target && duckMateNames.has(c.target)))
    .slice(-4)
    .map((c) => c.text);
  const formattedClues = player.clues
    .filter(
      (c) =>
        !(c.target && duckMateNames.has(c.target) && c.score > 0) &&
        (c.score !== 0 ||
          c.text.includes('做任务') ||
          c.text.includes('倒地现场') ||
          c.text.includes('烤鹅腿') ||
          c.text.includes('惨叫声') ||
          c.text.includes('爆炸') ||
          c.text.includes('炸弹'))
    )
    .slice(-4)
    .map((c) => c.text);
  // Deduplicated plain room sightings (NO confusing "27秒前 / 14秒前" stopwatches!)
  const seenMap = new Map();
  for (const s of player.ai.sightings || []) {
    if (now - s.at <= 90000 && aliveOthers.includes(s.name)) {
      seenMap.set(s.name, s.room);
    }
  }
  const recentSightings = [...seenMap.entries()].map(([name, room]) => `在${room}见过${name}`);

  const contradictions = detectTranscriptContradictions(player, engine, now);
  const { summaryText: priorRoundsText, silencedAlerts } = buildPriorRoundsSummary(player, engine, aliveOthers);
  const coTravelNames = aliveOthers.filter((n) => (player.ai.coTravelCounts?.get(n) || 0) >= 3);
  const trustedNames = [
    ...new Set([
      ...aliveOthers.filter((n) => (player.suspectScores.get(n) || 0) <= -14),
      ...coTravelNames
    ])
  ];
  const exposedWitnesses = (player.ai.exposedTo || []).filter((n) => aliveOthers.includes(n));

  const deadPlayers = engine.players.filter((p) => !p.alive);
  const deadLabels = deadPlayers.map((p) => {
    if (p.name === m.victimName) return `${p.name}(本轮遇害)`;
    if (p.diedRound === (m.round || 1) && String(p.deathReason || '').includes('鹈鹕')) {
      return `${p.name}(本轮无尸失踪·已死)`;
    }
    if (p.diedRound === (m.round || 1)) return `${p.name}(本轮已阵亡)`;
    return `${p.name}(已出局)`;
  });
  const hasMissingVictim = deadPlayers.some(
    (p) => p.name !== m.victimName && p.diedRound === (m.round || 1) && String(p.deathReason || '').includes('鹈鹕')
  );
  const bellDigestionSuspect =
    m.reason === 'bell' && hasMissingVictim && m.reporterName !== player.name && aliveOthers.includes(m.reporterName)
      ? m.reporterName
      : null;
  const endgameCount = aliveOthers.length + 1;
  const isGoodPlayer = ROLES[player.role].faction === 'goose';
  const queue = m.speakerQueue || [];
  const myQueueIdx = queue.indexOf(player.id);
  const remainingSpeakers = (myQueueIdx >= 0 ? queue.slice(myQueueIdx + 1) : [])
    .map((id) => engine.players.find((p) => p.id === id && p.alive)?.name)
    .filter(Boolean);
  const alreadySpoken = (m.transcript || []).map((t) => t.speakerName);

  const lines = [
    `【我是谁】${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}${
      duckMates.length ? ` | 坏鸭队友:${duckMates.join('、')}` : ''
    }`,
    deadLabels.length
      ? `💀【已阵亡/出局（死人不能发言不能投票！严禁点死人补路线/发言！）】${deadLabels.join('、')}${
          hasMissingVictim ? '（注：有人无尸失踪，场上极可能有鹈鹕！）' : ''
        }`
      : '',
    `【当前存活】${[player.name, ...aliveOthers].join('、')}`,
    remainingSpeakers.length
      ? `【发言顺位】已发言:${alreadySpoken.join('、') || '无'} | 后置位未发言:${remainingSpeakers.join('、')}（想听谁发言只能点这些后置位活人）`
      : `【发言顺位】我是末置位（最后一位发言！后面没人能补路线了，说完立刻投票，直接定票或弃票！）`,
    bellDigestionSuspect && isGoodPlayer
      ? `⚠️【拍铃消化警报】${bellDigestionSuspect}主动拍铃后立刻有人无尸失踪！鹈鹕吞人后最常立刻拍铃消化，${bellDigestionSuspect}是头号鹈鹕嫌疑人！`
      : '',
    isGoodPlayer && endgameCount <= 4
      ? `⚠️【${endgameCount}人残局归票铁律】现在每票定生死！绝不和同行互保/路线互证的队友${
          trustedNames.length ? `（${trustedNames.join('、')}）` : ''
        }反手互投，必须集中票数投出落单外置位嫌疑人，平票散会直接输！`
      : '',
    hardClues.length
      ? `🚨【我的永久铁证(绝对事实，第一句直接点号数说清地点和行为)】${hardClues.join('；')}`
      : '',
    silencedAlerts.length ? silencedAlerts.map((a) => a.text).join('；') : '',
    contradictions.length ? `⚠️【房间位置矛盾】${contradictions.map((c) => c.text).join('；')}` : '',
    isDuckRole(player.role) && exposedWitnesses.length
      ? `⚠️【暴露风险】${exposedWitnesses.join('、')}看到了我行凶/钻密道，冷静质疑其说法，绝不承认！`
      : '',
    engine.enableSpecialRoles
      ? `【本局可能出现的特殊职业】警长、侦探(验血手印)、加拿大(死后自动报警)、变形鸭(变身成他人外貌嫁祸)、炸弹王(定时炸弹可传递)、呆呆鸟(被投独赢)、鹈鹕(整只吞人独赢)`
      : '',
    player.ai.playbook?.summary ? `【私密策略】${player.ai.playbook.summary}` : '',
    player.coachWhisper &&
    (player.coachWhisper.scope === 'meeting' ||
      (() => {
        const h = parseCoachVoteHint(player.coachWhisper, aliveOthers);
        return Boolean(h.pushTarget || h.avoidTarget || h.forceSkip);
      })())
      ? `🎧【教练绝密耳麦密令(最高优先级，自然融入不提教练)】“${player.coachWhisper.text}”`
      : '',
    `【第${m.round || 1}轮案情】${
      m.reason === 'body'
        ? `${m.reporterName}在${m.location}发现${m.victimName}遇害${
            m.deathCause === 'bomb' ? '（死因：定时炸弹爆炸！炸弹会击鼓传花传递，说明场上有炸弹王）' : ''
          }`
        : `${m.reporterName}拍紧急会议铃`
    }${
      m.canadianTrigger && m.reporterId === player.id
        ? '（你刚刀中了加拿大被迫1秒自动报警，注意圆谎！）'
        : ''
    }`,
    `【我本轮走过的房间】${player.ai.roomHistory.slice(-8).join(' → ') || '红毯宴会厅'}`,
    recentSightings.length ? `【我刚才见过的玩家】${recentSightings.join('，')}` : '',
    formattedClues.length ? `【我的重点见闻】${formattedClues.join('；')}` : '',
    trustedNames.length ? `【同走互保/较信任】${trustedNames.join('、')}` : '',
    priorRoundsText ? `📜【前轮会议完整记录(全员听过，严禁失忆)】\n${priorRoundsText}` : '',
    player.ai.roundMemory?.length ? `【我的跨轮账本】${player.ai.roundMemory.slice(-3).join('；')}` : '',
    `【本轮已听发言（直呼号数回应，严禁报秒数、严禁模糊用“你”）】\n${
      m.transcript.slice(-8).map((t) => `${t.speakerName}: ${t.text}`).join('\n') || '（我是首位发言，请简明报出案情/走过的房间和所见）'
    }`
  ].filter(Boolean);
  return lines.join('\n');
}

function parseTwoLineSpeech(raw, fallbackSpeech) {
  const text = String(raw || '').trim();
  const thMatch = text.match(/心声[:：]\s*([^\n]+)/);
  const spStart = text.match(/发言[:：]\s*/);
  let speech = '';
  if (spStart) {
    const after = text.slice(spStart.index + spStart[0].length);
    const nextThought = after.search(/\n\s*(心声|思考)[:：]/);
    speech = (nextThought >= 0 ? after.slice(0, nextThought) : after).replace(/\r?\n+/g, ' ').trim();
  } else {
    const lines = text.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const nonThought = lines.filter((l) => !/^(心声|思考)[:：]/.test(l)).join(' ');
    speech = (nonThought || lines[0] || '').replace(/^发言[:：]\s*/, '').trim();
  }
  let thought = thMatch ? thMatch[1].trim() : '梳理路线再定票';
  speech = speech.replace(/^["'「“]+|["'」”]+$/g, '');
  // Clean punctuation-aware trim at 68 chars so speeches ALWAYS stay crisp and concise!
  if (speech.length > 68) {
    const cut = speech.slice(0, 68);
    const punc = Math.max(cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'));
    speech = punc >= 18 ? cut.slice(0, punc + 1) : cut;
  }
  thought = thought.replace(/^["'「“]+|["'」”]+$/g, '').slice(0, 56);
  return { speech: speech || fallbackSpeech, thought };
}

/**
 * Hard safety net: strips accidental LLM calls asking ALREADY-DEAD players to speak/give routes
 * (e.g., when a Pelican silently digested someone before the meeting!).
 */
export function sanitizeDeadRouteRequests(speech, engine) {
  let s = String(speech || '');
  const deadNames = engine.players.filter((p) => !p.alive).map((p) => p.name);
  if (!deadNames.length) return s;
  for (const dn of deadNames) {
    const esc = dn.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const badRe = new RegExp(`(?:先?听|让|请|等|叫)?${esc}(?:也|再|先)?(?:补路线|报路线|报位置|说路线|解释|发言|怎么说|说清楚)[^。！？]*[。！？，,]?`, 'g');
    if (badRe.test(s)) {
      s = s.replace(badRe, '').replace(/[，,]\s*$/, '。').replace(/^[，,。\s]+/, '').trim();
    }
  }
  return s || speech;
}

export function extractLiveSpeechPreview(fullRaw) {
  const s = String(fullRaw || '');
  const spMatch = s.match(/发言[:：]\s*/);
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
  const exact = names.find((n) => s.includes(n));
  if (exact) return exact;
  // Also match bare seat digits (e.g. "3" -> "3号")
  const numMatch = s.match(/([1-9])/);
  if (numMatch) {
    const byNum = names.find((n) => n === `${numMatch[1]}号`);
    if (byNum) return byNum;
  }
  return null;
}

function parseCoachVoteHint(whisperInput, aliveOthers) {
  if (!whisperInput) return { pushTarget: null, avoidTarget: null, forceSkip: false };
  const isObj = typeof whisperInput === 'object';
  const text = String(isObj ? whisperInput.text || '' : whisperInput);
  if (!text) return { pushTarget: null, avoidTarget: null, forceSkip: false };
  const isMeetingScope = !isObj || whisperInput.scope === 'meeting';
  const forceSkip = /弃票|别投人|跳过/.test(text);
  let pushTarget = null;
  let avoidTarget = null;
  for (const name of aliveOthers) {
    const num = name.replace(/号$/, '');
    const mentioned = text.includes(name) || (num !== name && new RegExp(`(?:^|[^0-9])${num}(?:号|[^0-9]|$)`).test(text));
    if (!mentioned) continue;
    const pat = num !== name ? `(?:${name}|${num})` : name;
    if (new RegExp(`(别投|不要投|呆呆鸟|保|好人).*${pat}|${pat}.*(别投|不要投|呆呆鸟|是好人|保)`).test(text)) {
      avoidTarget = name;
    } else if ((isMeetingScope ? /投|出|踩|坏鸭|凶手|狼|刀/ : /投|出|踩|重点盘|坏鸭|凶手|狼/).test(text)) {
      pushTarget = name;
    }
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
  const clauses = String(text || '').split(/[，,。！？!?;；\n]+/);
  const hits = new Map();
  for (const clause of clauses) {
    if (!clause.trim()) continue;
    for (const name of candidateNames) {
      if (!clause.includes(name)) continue;
      const esc = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      if (new RegExp(`(?:别|不要|先不)(?:投|出)(?:给)?${esc}`).test(clause)) continue;
      const strong = new RegExp(
        `${esc}[^，。！？]{0,8}(?:钻密道|当面刀|刀人|刀了|吞人|是坏鸭|是狼|是鹈鹕|血手印|假做任务|纯属编|撒谎)|(?:亲眼|铁证|查杀|验出)[^，。！？]{0,8}${esc}`
      ).test(clause);
      const normal =
        strong ||
        new RegExp(
          `(?:投|出|踩|冲)(?:给|掉)?${esc}|${esc}[^，。！？]{0,6}(?:可疑|嫌疑|最像|偏狼|像鹈鹕|没抱团)`
        ).test(clause);
      if (normal) {
        hits.set(name, Math.max(hits.get(name) || 0, strong ? 45 : 22));
      }
    }
  }
  return hits;
}

function getAlibiPartners(player, engine, aliveOthers) {
  const set = new Set();
  for (const name of aliveOthers) {
    if ((player.suspectScores.get(name) || 0) <= -14) set.add(name);
    if ((player.ai.coTravelCounts?.get(name) || 0) >= 3) set.add(name);
  }
  // Also recognize mutual same-room corroboration spoken at the current Round Table!
  const myRoomSet = new Set(player.ai.roomHistory.slice(-8));
  for (const entry of engine.meeting?.transcript || []) {
    if (!aliveOthers.includes(entry.speakerName)) continue;
    if (entry.text.includes(player.name) && /(?:见过|见|一起|抱团|互保|同场|作证)/.test(entry.text)) {
      const iSawThem = (player.ai.sightings || []).some((s) => s.name === entry.speakerName && myRoomSet.has(s.room));
      if (iSawThem) set.add(entry.speakerName);
    }
  }
  return [...set];
}

export class ManorMeetingBrain {
  constructor() {
    this.prefetchCache = new Map();
  }

  clearPrefetch(playerId = null) {
    if (playerId) this.prefetchCache.delete(playerId);
    else this.prefetchCache.clear();
  }

  prefetchSpeaker(player, engine) {
    if (!player?.isAI || !engine.meeting) return;
    const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
    if (!hasValidLlmConfig(cfg)) return;

    const tLen = engine.meeting.transcript.length;
    const whisperAt = player.coachWhisper?.at || 0;
    const aliveOthers = engine.players
      .filter((p) => p.alive && p.id !== player.id)
      .map((p) => p.name);
    const ctx = buildCompactContext(player, engine, aliveOthers);
    const fallback = this.runLocalDebate(player, engine, aliveOthers);

    const promise = streamChatCompletion(
      cfg,
      [
        { role: 'system', content: SPEECH_SYSTEM_PROMPT },
        { role: 'user', content: ctx }
      ],
      { maxTokens: 115, temperature: 0.72, timeoutMs: MEETING_SPEECH_TIMEOUT_MS }
    )
      .then(({ content, firstTokenMs, totalMs }) => {
        const parsed = parseTwoLineSpeech(content, fallback.speech);
        parsed.speech = sanitizeDeadRouteRequests(parsed.speech, engine);
        return { ...parsed, latencyMs: firstTokenMs || totalMs, source: 'llm' };
      })
      .catch(() => ({ ...fallback, latencyMs: 1, source: 'local' }));

    this.prefetchCache.set(player.id, { promise, transcriptLen: tLen, whisperAt });
  }

  async generateSpeechStream(player, engine, onPartial = () => {}) {
    const aliveOthers = engine.players
      .filter((p) => p.alive && p.id !== player.id)
      .map((p) => p.name);
    const fallback = this.runLocalDebate(player, engine, aliveOthers);

    const cached = this.prefetchCache.get(player.id);
    this.prefetchCache.delete(player.id);
    if (
      cached &&
      cached.transcriptLen === engine.meeting.transcript.length &&
      cached.whisperAt === (player.coachWhisper?.at || 0)
    ) {
      const res = await cached.promise;
      onPartial(res.speech);
      return res;
    }

    const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
    if (!hasValidLlmConfig(cfg)) {
      onPartial(fallback.speech);
      return { ...fallback, latencyMs: 1, source: 'local' };
    }

    const ctx = buildCompactContext(player, engine, aliveOthers);
    try {
      const { content, firstTokenMs, totalMs } = await streamChatCompletion(
        cfg,
        [
          { role: 'system', content: SPEECH_SYSTEM_PROMPT },
          { role: 'user', content: ctx }
        ],
        {
          maxTokens: 115,
          temperature: 0.72,
          timeoutMs: MEETING_SPEECH_TIMEOUT_MS,
          onDelta: (_delta, full) => {
            const preview = extractLiveSpeechPreview(full);
            if (preview) onPartial(preview);
          }
        }
      );
      const parsed = parseTwoLineSpeech(content, fallback.speech);
      parsed.speech = sanitizeDeadRouteRequests(parsed.speech, engine);
      return { ...parsed, latencyMs: firstTokenMs || totalMs, source: 'llm' };
    } catch {
      onPartial(fallback.speech);
      return { ...fallback, latencyMs: 1, source: 'local' };
    }
  }

  async decideAllVotesParallel(aliveAIs, engine) {
    const tasks = aliveAIs.map(async (player) => {
      const aliveOthers = engine.players
        .filter((p) => p.alive && p.id !== player.id)
        .map((p) => p.name);
      const fallbackName = this.decideLocalVote(player, engine, aliveOthers);
      const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;

      if (!hasValidLlmConfig(cfg)) {
        return { playerId: player.id, targetName: fallbackName, latencyMs: 1, source: 'local' };
      }

      const ctx = buildCompactContext(player, engine, aliveOthers);
      try {
        const { content, latencyMs } = await fastSingleCompletion(
          cfg,
          [
            { role: 'system', content: FAST_VOTE_SYSTEM_PROMPT },
            { role: 'user', content: ctx }
          ],
          { maxTokens: 40, temperature: 0.25, timeoutMs: FAST_VOTE_TIMEOUT_MS }
        );
        const clean = String(content || '').trim();
        const voteLine = clean.match(/投票[:：]\s*([^\n]+)/)?.[1] || clean.split(/\r?\n/).pop() || clean;
        const matched = matchNameOrSeat(voteLine, aliveOthers);
        let targetName = /skip|弃票/i.test(voteLine) && !matched ? 'skip' : matched || fallbackName;

        // Consistency & 3-player endgame sanity guard for Good players:
        // Never contradict your own declared vote to vote out a corroborated alibi buddy!
        if (ROLES[player.role].faction === 'goose' && engine.meeting) {
          const hint = parseCoachVoteHint(player.coachWhisper, aliveOthers);
          if (!hint.pushTarget && !hint.forceSkip) {
            const myEntries = engine.meeting.transcript.filter((t) => t.speakerId === player.id);
            const myDeclared = myEntries.length
              ? extractDeclaredVote(myEntries[myEntries.length - 1].text, aliveOthers)
              : null;
            const buddies = getAlibiPartners(player, engine, aliveOthers);
            if (myDeclared && targetName !== myDeclared && (buddies.includes(targetName) || targetName === 'skip')) {
              targetName = myDeclared;
            } else if (aliveOthers.length === 2 && buddies.length === 1 && targetName === buddies[0]) {
              const outsider = aliveOthers.find((n) => n !== buddies[0]);
              if (outsider && !hint.avoidTarget) targetName = outsider;
            }
          }
        }
        return { playerId: player.id, targetName, latencyMs, source: 'llm' };
      } catch {
        return { playerId: player.id, targetName: fallbackName, latencyMs: 1, source: 'local' };
      }
    });

    return Promise.all(tasks);
  }

  decideLocalVote(player, engine, aliveOthers) {
    const meeting = engine.meeting;
    const role = player.role;

    // Respect Coach's per-round secret whisper with highest priority!
    const hint = parseCoachVoteHint(player.coachWhisper, aliveOthers);
    if (hint.pushTarget) return hint.pushTarget;
    if (hint.forceSkip) return 'skip';

    const duckMates =
      isDuckRole(role)
        ? engine.players.filter((p) => isDuckRole(p.role) && p.id !== player.id).map((p) => p.name)
        : [];

    const crowdHeat = new Map();
    const dodoNames = new Set();
    if (hint.avoidTarget) dodoNames.add(hint.avoidTarget);

    for (const entry of meeting.transcript) {
      if (/说漏嘴|千万别投我|忘了按报警|投我/.test(entry.text)) {
        dodoNames.add(entry.speakerName);
      }
      const targets = aliveOthers.filter((c) => c !== entry.speakerName);
      const accused = extractAccusedTargets(entry.text, targets);
      for (const [candidate, weight] of accused.entries()) {
        crowdHeat.set(candidate, (crowdHeat.get(candidate) || 0) + weight);
      }
    }

    if (role === 'dodo') {
      return Math.random() < 0.5 ? 'skip' : aliveOthers[0] || 'skip';
    }

    if (role === 'pelican') {
      const targets = aliveOthers.filter((n) => n !== hint.avoidTarget && !dodoNames.has(n));
      const hot = targets.sort((a, b) => (crowdHeat.get(b) || 0) - (crowdHeat.get(a) || 0))[0];
      return hot || 'skip';
    }

    if (isDuckRole(role)) {
      const targets = aliveOthers.filter((n) => !duckMates.includes(n) && n !== hint.avoidTarget);
      const hot = targets.sort((a, b) => (crowdHeat.get(b) || 0) - (crowdHeat.get(a) || 0))[0];
      return hot || 'skip';
    }

    const hard = player.getTopHardSuspect(aliveOthers);
    if (hard && !dodoNames.has(hard)) return hard;

    // Silenced accuser check: if Round N accuser just got murdered in Round N+1, vote their target!
    const { silencedAlerts } = buildPriorRoundsSummary(player, engine, aliveOthers);
    const silencedTarget = silencedAlerts.find((a) => !dodoNames.has(a.target))?.target;
    if (silencedTarget) return silencedTarget;

    // Auto-detected route lie caught in transcript -> immediate high-confidence vote!
    const caughtLiar = detectTranscriptContradictions(player, engine).find(
      (c) => aliveOthers.includes(c.targetName) && !dodoNames.has(c.targetName)
    );
    if (caughtLiar) return caughtLiar.targetName;

    // Pelican bell-digestion tell: ringing emergency bell right as someone vanished without a corpse!
    const hasMissingVictim = engine.players.some(
      (p) => !p.alive && p.name !== meeting.victimName && p.diedRound === (meeting.round || 1) && String(p.deathReason || '').includes('鹈鹕')
    );
    if (meeting.reason === 'bell' && hasMissingVictim && aliveOthers.includes(meeting.reporterName) && !dodoNames.has(meeting.reporterName)) {
      crowdHeat.set(meeting.reporterName, (crowdHeat.get(meeting.reporterName) || 0) + 55);
    }

    // 3-player endgame buddy-pair lock: NEVER split-vote against your corroborated walking buddy!
    const buddies = getAlibiPartners(player, engine, aliveOthers);
    if (aliveOthers.length === 2 && buddies.length === 1) {
      const outsider = aliveOthers.find((n) => n !== buddies[0]);
      if (outsider && !dodoNames.has(outsider)) return outsider;
    }

    // Honor own declared vote in speech unless someone else clearly overtook with hard proof
    const myEntries = meeting.transcript.filter((t) => t.speakerId === player.id);
    const myDeclared = myEntries.length
      ? extractDeclaredVote(myEntries[myEntries.length - 1].text, aliveOthers)
      : null;
    if (myDeclared && !dodoNames.has(myDeclared) && !buddies.includes(myDeclared)) {
      return myDeclared;
    }

    let best = 'skip';
    let bestScore = 26;
    for (const name of aliveOthers) {
      if (dodoNames.has(name)) continue;
      const buddyPenalty = buddies.includes(name) ? -35 : 0;
      const total = (player.suspectScores.get(name) || 0) + (crowdHeat.get(name) || 0) + buddyPenalty;
      if (total > bestScore) {
        bestScore = total;
        best = name;
      }
    }
    return best;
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
      .find(
        (t) =>
          t.speakerName !== player.name &&
          t.text.includes(player.name) &&
          /坏鸭|凶手|可疑|投|自爆|密道|管道|站尸体|出|假做任务|破绽/.test(t.text)
      );

    // Find any heated accusation already made on the table so later speakers naturally weigh in!
    const tableAccuse = [...meeting.transcript]
      .reverse()
      .map((t) => {
        const tgt = aliveOthers.find(
          (n) => n !== t.speakerName && t.text.includes(n) && /坏鸭|凶手|铁狼|密道|管道|刀|出|投|撒谎/.test(t.text)
        );
        return tgt ? { accuser: t.speakerName, target: tgt } : null;
      })
      .find(Boolean);

    if (role === 'dodo') {
      const baitRoom = player.ai.playbook?.baitRoom || meeting.location;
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
      return {
        thought: `顺水推舟跟票${target}`,
        speech: `我走${myRoute}${sightText}。听下来${target}破绽最大，我投${target}。`
      };
    }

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
          speech: `我在${meeting.location}发现${meeting.victimName}倒了，刚瞄见${scapegoat}跑开，听${scapegoat}解释。`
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
        speech: `我走${fakeRoute}做任务。刚才${scapegoat}动线怪怪的，先听${scapegoat}报位置。`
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
      const clueText = (hardPool[0]?.text || '').replace(/[！!。，,]+$/, '').slice(0, 34);
      const sheriffClaim = role === 'sheriff' ? '我警长，' : '';
      return {
        thought: `铁证直出${hardSuspect}`,
        speech: `${sheriffClaim}我${clueText}！路线${myRoute}，铁票出${hardSuspect}。`
      };
    }

    const stackClue = (player.hardClues || []).find((c) => c.text.includes('人群混刀'));
    if (stackClue) {
      return {
        thought: `锁定混刀范围`,
        speech: `别盘场外人，${stackClue.text.slice(0, 42)}，只在现场几位里出。`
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

    const queue = meeting.speakerQueue || [];
    const myQIdx = queue.indexOf(player.id);
    const remaining = (myQIdx >= 0 ? queue.slice(myQIdx + 1) : [])
      .map((id) => engine.players.find((p) => p.id === id && p.alive)?.name)
      .filter(Boolean);
    const isLastSpeaker = remaining.length === 0;
    const canAskSpeak = (name) => Boolean(name && remaining.includes(name));

    if (tableAccuse) {
      return {
        thought: isLastSpeaker ? `末置位表态` : `听焦点对质`,
        speech: canAskSpeak(tableAccuse.target)
          ? `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。先听${tableAccuse.target}怎么回${tableAccuse.accuser}。`
          : `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。听下来${tableAccuse.target}嫌疑偏大，我跟投${tableAccuse.target}。`
      };
    }

    return {
      thought: isLastSpeaker ? `末置位总结定票` : `报路线等后置位`,
      speech: `我走${myRoute}${trusted ? `，和${trusted}互证` : sightText}。${
        topSuspect
          ? canAskSpeak(topSuspect)
            ? `${topSuspect}动线怪，先听${topSuspect}报位置。`
            : `${topSuspect}动线最可疑，这轮我投${topSuspect}。`
          : isLastSpeaker
            ? '目前信息不够，我先弃票。'
            : `信息不多，先听${remaining[0]}报路线。`
      }`
    };
  }
}
