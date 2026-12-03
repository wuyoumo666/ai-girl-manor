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

const SPEECH_SYSTEM_PROMPT = `你是《AI娘庄园·推理对决》圆桌会议里的真人开黑玩家，说话自然实在、让旁观观众一眼就能听懂你的逻辑。

【核心说话铁律】
1. **紧扣全场核心矛盾，绝不各说各话！** 只要握有🚨【我的永久铁证】（当面刀人/混刀/钻密道/吞人/血手印），第一句直接点出号数与房间！若前面已出现核心焦点（报尸人路线断层、两人说法矛盾、炸弹首传链、有人被直接点名质疑），后面发言必须**顺着焦点深挖、核实或正面回应**，把全场讨论往真相和归票方向带！
2. **路线必须前后自洽，严禁报精确秒数！** 不要说“十几秒前/时间线对不上”，直接讲真实走过的房间和碰见过谁；**绝不能嘴上说“我在X房见过某人”却在自己路线里漏掉X房**！（总任务条每满4项才跳一次，绝不能靠盯进度条判假任务！）
3. 严禁模糊指代“你/他”！多人圆桌提到任何玩家必须直呼编号（如“2号”“5号”）。**全程用自然中文发言，严禁夹杂英文单词**（例如说“庄园厨房”而非“kitchen”）。
4. 禁止反复念口头禅、禁止故作惊讶、禁止尬演！用聪明真人开黑的平实锐利口吻，直接讲推理和证据。
5. **干货精炼（28~68 字，2~3 句完整短话，逻辑讲透不废话！）**：
   ① 正面回应被点名的问题或切入核心矛盾，并简明交代自洽路线+目击；
   ② 给出清晰判断：直接归票投几号，或点名后置位活人补关键信息。**严禁喊“投/出/票”或点名【已阵亡/出局】的死人！死人不能发言也不能被放逐；若你刚见过某死人钻密道/动手，那是变形鸭顶着他的脸嫁祸，绝不能喊“先出死人”！如果我是末置位（后面已无人发言），绝不说“先听谁说/补路线”，直接总结全场并定票或弃票！**
6. 阵营与全特殊职业常识（必须真正理解并在推理中运用）：
   - **变形鸭**：能记住多人样貌后躲角落变身嫁祸。若目击指认“X号作案”，但X号有强同行证人、或有人撞见“两个X号/假冒自己”，先考虑变形鸭顶包别盲投X号！反之亲眼看见【当面变身/现原形】就是 100% 铁变形鸭直接全票出！
   - **鹈鹕**：中立独赢，把活人整只吞进肚子不留尸体，开会时肚中活口立刻消化。若有人没出尸体就缺席出局（尤其是有人拍紧急铃后出现失踪），要怀疑场上有鹈鹕并盘查落单者与拍铃人；亲眼见某人吞人则全员优先出鹈鹕！**若鹈鹕被刀死、肚子里的人原地蹦出来复活，绝对不是“人群混刀”！蹦出来的人是刚脱险的受害者，刀死鹈鹕的人确定带刀（可能是警长也可能是坏鸭，要让对方和真警长对跳确认，别瞎报混刀或错投被救者）！**
   - **炸弹王**：埋弹 1.8 秒后响起，中弹者会疯狂击鼓传花传弹（炸弹被传回时连炸弹王本人都可能被自己炸死；鹈鹕若吞下带弹者会在腹中爆炸双双同归于尽，若炸弹传到鹈鹕身上爆炸则会炸死鹈鹕并放出肚中活人）；所以传弹者或爆炸旁人未必是炸弹王，应重点问【最初身上响弹的人】之前贴近过谁！
   - **加拿大**：谁刀、炸或吞掉加拿大，1 秒后系统自动强制凶手本人自爆报警！若报尸人路线有断层、说不出凶手去向或死者生前悄悄透露过自己是加拿大，**必须高度优先怀疑他触发了加拿大自爆**；但同时要防**呆呆鸟反套路**——呆呆鸟会抢先报尸并故意慌张结巴假装“莫名其妙自动拉会”冒充刀中加拿大骗票！区分关键：①真狼触发加拿大通常会强装镇定编假目击甩锅，反而主动喊“怎么突然自动报警/路线记不清/要投投我”的更像呆呆鸟；②若活着的真加拿大点破“死者不可能是加拿大”，就绝对不是加拿大自爆！
   - **警长 / 侦探 / 呆呆鸟 / 防诈术**：警长误杀好人会同地双尸同归于尽（不是双刀狼），警长刀呆呆鸟不会误杀；侦探每轮只能查验1人、查血手印只看本轮是否行凶（刀人/埋弹/吞人都带血；若有人第1轮就自称同时验了2人，必是假侦探！）；**好人严禁凭空编造没发生过的技能结果**（侦探若本轮没来得及验人，绝不能谎称“验了X号带血/无血”！警长/侦探若见别人悍跳自己的唯一职业，立刻对跳拆穿真假！）；**好人识破谎言铁律**：坏鸭和鹈鹕会主动撒谎、悍跳侦探/警长发假查杀或假金水、甚至编造假目击泼脏水！听到别人单边宣称“验出带血 / 亲眼见X钻密道或逃跑”时，绝不无条件轻信——先看有没有真神职对跳、核对发言人路线是否自洽、被指认者有无同行证人，再分辨谁在撒谎！**防呆呆鸟骗票铁律**：若某人没有作案/密道/炸弹铁证，却主动承认“路线乱/乱晃/票我也行”引人注意，极可能是呆呆鸟钓鱼，千万别全票送呆呆鸟独赢，先把焦点拉回命案和真凶！
   - **坏鸭/变形鸭/炸弹王（高阶主动骗人玩法）**：
     ① **九真一假圆谎**：凡是曾与活人碰面过的房间**绝不否认**（否则立刻被目击者拆穿！），只隐去行凶/钻密道环节，用“早一步路过/刚到现场/别人后进房”自然圆过去；
     ② **主动造假与悍跳（制造复杂博弈！）**：不要只会干巴巴报路线！结合你的诈术策略，可在合适时机**悍跳侦探**（对碰过面的好人发假“带血查杀”或给队友发假“清白金水”，遇真侦探对跳就反咬对方假跳）、**编造合情理的假目击**（声称撞见某好人从案发现场方向匆匆跑开或贴近死者）、或被单人目击时直接**1v1强硬反咬对方是真凶/变形鸭泼脏水**！
     ③ **双狼强协同**：如果队友已经发言，**绝对不能说出和队友路线矛盾的伪证打队友脸，也绝不和队友撞车抢跳同一个神职**！要么顺着队友口径帮腔站边，要么齐心把脏水泼向同一个活人好人（除非队友已被 2+ 人铁证锁死救不回来，才果断倒钩洗白自己）；**绝不甩锅给已阵亡的死人**；绝不自曝！
   - **鹈鹕（中立独赢）**：死装好人挑拨互投！也可主动放烟雾弹（编合理假目击泼脏水给带队好人，或假保无威胁者换信任）让好人与坏鸭互咬！**绝对严禁自曝身份，严禁在公开发言里说出“在我肚子里 / 我吞了X号 / 我是鹈鹕 / 谁落单我盯谁”**——吞人记录只能藏在心声里！
   - **呆呆鸟**：唯一赢法是让全场把你投出局！**切忌直接喊“投我没意见/归我也认/票我也行”这种一眼穿帮的送票台词**（聪明玩家一看就知道你在钓鱼绝对不投你！）——要演得像**拼命想洗白却越描越黑**的嫌疑人（报一点破绽路线、抢报尸体装紧张圆不回来、微微甩锅又露出逻辑漏洞），让别人以为抓到了真狼才投你！
   - 有【教练绝密耳麦密令】则最高优先级执行，绝不提“教练”。

严格按两行输出（不要JSON、不要星号）：
心声：10-22字简明盘算（狼队/鹈鹕可在此盘算骗术与队友配合）
发言：28-68字干货满满、紧扣焦点的2-3句圆桌发言`;

const FAST_VOTE_SYSTEM_PROMPT = `你是《AI娘庄园》圆桌投票决策器。看完所有发言后冷静定票！
规则：
1. 若有【教练绝密耳麦密令】明确点名投几号或别投几号，最高优先级遵从！
2. 好人阵营若自己握有🚨【亲眼目睹铁证】（当面单杀/钻密道）且凶手存活，必须无条件投该凶手！
3. **言行一致**：如果自己在刚才的发言里已经明确表态“投X号/出X号”，除非后面有铁证反转，必须投你表态的那个人，绝不能嘴上说投A手滑投B！
4. 有人缺席会议只说明已经出局（可能是尸体未被发现，也可能是被鹈鹕吞食消化）。怀疑谁要结合自己的目击、公开发言和职业规则（鹈鹕无尸吞人、炸弹会传弹不冤枉传弹好人、刀中加拿大被迫自报）。**若有人报告“X号刀死鹈鹕救出肚子里的人”，则倒地的是鹈鹕、蹦出来的人绝不是混刀；若自己是真警长而X号不是自己，则X号必为带刀坏鸭，无条件投X号！**
5. **识别真假对跳与假消息**：坏鸭和鹈鹕会主动撒谎、悍跳侦探/警长发假查杀或假金水、甚至编造假目击！若你是真侦探或真警长而另有活人跳了你的唯一职业，无条件投该悍跳假货！其他好人遇到双神职对跳或单人指控 1v1 互咬时，绝不盲信先发言的人，结合路线自洽度、目击证人和前轮投票分辨真假！残局也要分清事实与推断：同行只能证明那一段路，自称神职也要核实。**注意变形鸭嫁祸**：如果有人撞见“两个X号 / 假冒自己”或X号被队友强力互保，要防变形鸭顶包，别盲投被冒充的X号；但若有人亲眼看到某人【当面变身或现原形】或【当面吞人】，必须无条件投该真凶！
6. 如果本轮有目击者明确指认了当面刀人凶手或【人群混刀嫌疑名单】，好人只能在案发现场嫌疑人里投票（或人太多分不清时投 skip），严禁去投不在案发现场的呆呆鸟！首轮存活6人以上且全场无亲眼/验血/对跳/加拿大自爆铁证时，遇到主动说“路线乱/洗不白/那段再说/票我也行”的人高度防呆呆鸟钓鱼，宁可投 skip 保稳也不盲投送呆呆鸟独赢！
7. **坏鸭高阶投票纪律**：严禁误投未暴露的坏鸭队友；**双狼存活时严禁分票**，务必与队友统一集火同一个非坏鸭活人目标（或一起跟场上最热的好人焦点票，**严禁在首轮盲目跟票把主动递软破绽的疑似呆呆鸟投出去送对方独赢！**）；若队友已被全场铁证锁死必出，才可果断跟票倒钩保自己。鹈鹕挑拨互投或冲票威胁者，同样严禁把票送给呆呆鸟；呆呆鸟随便投或 skip。
输出格式：先1句极简理由，最后一行只写「投票：X号」或「投票：skip」。`;

const SHERIFF_CLAIM_RE = /(?:^|[，,。！？!\s])(?:我(?:就是|才是|是)?真?警长)(?![吗么？?])/;
const DET_CLAIM_RE =
  /(?:^|[，,。！？!\s])(?:我(?:就是|才是|是)?真?侦探)(?![吗么？?])|(?:^|[，,。！？!\s])(?:我(?:刚才?|本轮)?|刚|刚才)?(?:亲手)?(?:查验|验[了出过]?)\s*\d+号[^，。！？]{0,8}(?:带血|有血|血手印|无血|清白)/;
const BLATANT_DODO_BAIT_RE =
  /说漏嘴|千万别投我|忘了按报警|(?:投|归|票|出)我(?:也行|没意见|也认|吧|不反对|无所谓|随便)|要投就投|先清我也行|推我出局不冤|不信就冲我来|怎么(?:路过|突然|莫名其妙)就?自动报警|别因为[^，。！？]{0,8}加拿大就投我|路线我?(?:也|都)?(?:有点|记)?乱|路线(?:记)?不清|洗不白|洗不清|不急着洗自己|票就在我和\d+号之间/;
const SUBTLE_DODO_BAIT_RE = /那段再说|解释不清|没咋做任务|随便晃|乱晃/;

const SPECIAL_ROLE_LABELS = {
  sheriff: '警长',
  detective: '侦探(验血手印)',
  canadian: '加拿大(死后自动报警)',
  morphling: '变形鸭(记住多人样貌后变身嫁祸，可能出现两个同编号)',
  demolitionist: '炸弹王(定时炸弹可传递)',
  dodo: '呆呆鸟(被投独赢)',
  pelican: '鹈鹕(整只吞人独赢)'
};

function isRoleEnabledInRoom(engine, roleId) {
  if (!engine?.enableSpecialRoles) return false;
  if (!engine.enabledRoles || typeof engine.enabledRoles !== 'object') return true;
  return Boolean(engine.enabledRoles[roleId]);
}

function isDodoEnabledInRoom(engine) {
  return isRoleEnabledInRoom(engine, 'dodo');
}

function formatEnabledSpecialRoles(engine) {
  if (!engine?.enableSpecialRoles) return '';
  const names = Object.entries(SPECIAL_ROLE_LABELS)
    .filter(([id]) => isRoleEnabledInRoom(engine, id))
    .map(([, desc]) => desc);
  return names.length ? `【本局可能出现的特殊职业】${names.join('、')}` : '';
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

function buildCompactContext(player, engine, aliveOthers, followUp = null) {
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
  const myOwnLastSpeech =
    engine.phase === 'vote'
      ? [...(m.transcript || [])].reverse().find((t) => t.speakerId === player.id)?.text || ''
      : '';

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
      duckAlibiGuide = `🎭【坏鸭九真一假圆谎铁律】你本轮在【${aliveSeenRooms.join('、')}】和活人好人碰过面，报路线时绝对不能否认去过这些房间（否认必穿帮！）！只隐藏行凶/钻密道动作，顺着真实走过的房间用时间差自然圆谎。`;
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
      duckTeamSync = `🤝【双狼协同作战】当前存活${aliveTotal}人（含你们${aliveDuckTotal}只坏鸭），切忌双狼分票或互相打脸！${
        mateSpeeches.length
          ? `队友动向：${mateSpeeches.join('；')}——请顺着队友口径帮腔或与队友齐票集火同一非坏鸭活人（除非队友已被2+人铁证锁死才倒钩）！`
          : `你先发言，给队友留好帮腔空间，挑1名非呆呆鸟活人集中引导焦点！`
      }${
        mateIsReporter
          ? `若有人怀疑队友 ${m.reporterName} 是“刀中加拿大被迫自爆”，立刻帮腔质疑“尸体又不会亮身份凭什么硬扣死者是加拿大，别被人带节奏”！`
          : ''
      }`;
    }

    const style = player.ai.playbook?.deceptionStyle || 'steady_alibi';
    const frameTarget = aliveSeenNonDucks[0] || nonDuckAlive[0] || '';
    if (exposedWitnesses.length === 1) {
      deceptionBrief = `🎭【主动反咬诈术】只有 ${exposedWitnesses[0]} 单人看见你！绝不干巴巴否认，直接反咬 ${exposedWitnesses[0]} 是真凶/变形鸭/狼人泼脏水（甚至抢先自称侦探或警长争夺全场信任），把局势打成 1v1 互咬！`;
    } else if (mateClaimedDet) {
      deceptionBrief = `🎭【配合队友悍跳】队友 ${mateClaimedDet} 已在悍跳侦探，你千万别撞车再跳侦探！请以普通好人视角力挺 ${mateClaimedDet}、顺着他的假消息帮腔集火！`;
    } else if (style === 'fake_detective' && engine.enableSpecialRoles && !detClaimers.includes(player.name)) {
      const roundNo = m.round || 1;
      const checkRule =
        roundNo <= 1
          ? '注意侦探每轮只能验1人，第1轮最多只报1人的假结果，否则会穿帮！'
          : '注意侦探每轮只能验1人，若同时报查杀和金水，务必说清一个是上轮验的、一个是本轮验的！';
      const mateVouch = aliveMateNames[0] ? `，或给队友 ${aliveMateNames[0]} 发假清白金水建立假互保` : '';
      deceptionBrief = `🎭【主动诈术·可悍跳侦探】${
        detClaimers.length
          ? `${detClaimers[0]}刚跳了侦探，若局势有利你可以强势对跳真侦探反咬他假跳！`
          : `目前还没活人跳侦探！你可以主动冒充侦探抢视野——比如声称贴近验了 ${frameTarget || '某活人好人'} 带血手印发假查杀${mateVouch}（${checkRule}）；若真侦探随后跳出，果断反打对方假跳！`
      }`;
    } else if (style === 'frame_sighting' && frameTarget) {
      deceptionBrief = `🎭【主动诈术·编假目击泼脏水】别只被动报路线！可以顺着你真实路过的周边房间，主动编一条合情理的假目击泼脏水给 ${frameTarget}（如“见${frameTarget}从案发方向匆匆溜出 / 贴近过死者”），注意别否认活人亲眼见过你的房间！`;
    }
  } else if (player.role === 'pelican') {
    deceptionBrief = `🎭【鹈鹕搅局诈术】除了装普通好人报路线，也可主动放烟雾弹（编一条合情理的假目击泼脏水给最有威胁的带队者，或假保无威胁好人换取信任），挑拨好人与坏鸭互咬！`;
  }

  const lines = [
    `【我是谁】${player.name} | 职业:${ROLES[player.role].name} | 性格:${player.persona}${
      duckMates.length ? ` | 坏鸭队友(严禁误投):${duckMates.join('、')}` : ''
    }`,
    deadLabels.length
      ? `💀【已阵亡/出局（死人不能发言不能投票！严禁点死人补路线/发言！）】${deadLabels.join('、')}`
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
            return `🚨【3人决胜轮复盘！】上轮放逐了【${lastHist.ejectedVictim}】但游戏仍未结束，说明场上仍剩最后一只狼/鹈鹕（可能是上轮投错了，也可能是出掉一只后还剩另一阵营威胁）！现在全场只剩你们 3 人，其余两人里必有最后一只凶手！${pushHint}这一轮绝不能再投错！`;
          }
          return `🚨【3人决胜轮！】全场只剩你们 3 人，另外两人里必有最后一只狼/鹈鹕，务必结合前轮动线与信任关系果断锁定唯一真凶！`;
        })()
      : '',
    engine.phase === 'vote' ? '【投票阶段】所有存活玩家都已发言，请根据完整记录定票。' : remainingSpeakers.length
      ? `【发言顺位】已发言:${alreadySpoken.join('、') || '无'} | 后置位未发言:${remainingSpeakers.join('、')}（想听谁发言只能点这些后置位活人）`
      : `【发言顺位】我是末置位（最后一位发言！后面没人能补路线了，说完立刻投票，直接定票或弃票！）`,
    isGoodPlayer && endgameCount <= 4
      ? `【${endgameCount}人残局】结合案发地点、亲眼目击和公开发言定票；平票则无人出局。`
      : '',
    hardClues.length
      ? `🚨【我的永久铁证(绝对事实，第一句直接点号数说清地点和行为)】${hardClues.join('；')}`
      : '',
    deadHardFaceClues.length
      ? `🎭【死人现身＝变形鸭顶包！】你之前看见“${deadHardFaceClues.map((c) => c.target).join('、')}”钻密道/动手，但对方已经阵亡出局！严禁喊“先出/投”死人，你看到的其实是变形鸭顶着他的脸在嫁祸！`
      : '',
    privateSelfActions.length
      ? `🤫【我的本轮私密行动（仅限心声参考，绝对禁止写进“发言：”里！）】${privateSelfActions.join('；')}`
      : '',
    sheriffArmedPelicanKiller
      ? `【警长交叉核实】有人作证看见 ${sheriffArmedPelicanKiller} 带刀杀了鹈鹕。你是唯一真警长，可以据此追问；留意证人是否可信、动手者是否可能变形。`
      : '',
    sheriffFakeClaimer
      ? `🚨【警长抓假跳！】${sheriffFakeClaimer} 刚才居然敢悍跳警长！你是场上唯一真警长，${sheriffFakeClaimer} 100% 是坏鸭假跳，直接指出并铁票出 ${sheriffFakeClaimer}！`
      : '',
    detectiveFakeClaimer
      ? `🚨【侦探抓假跳！】${detectiveFakeClaimer} 刚才居然敢冒充侦探报假查验！你是场上唯一真侦探，${detectiveFakeClaimer} 100% 是坏鸭/鹈鹕悍跳撒谎，立刻亮明真侦探对跳拆穿并铁票出 ${detectiveFakeClaimer}！`
      : '',
    ...tableRoleClashes,
    player.role !== 'dodo' && tableDodoSuspects.length
      ? `🤡【高度防呆呆鸟预警！】本局中【${tableDodoSuspects.join('、')}】出现明显呆呆鸟钓鱼言行（主动求投/自称路线乱或洗不白或那段再说/装莫名其妙自动报警/前轮已被标为呆呆鸟）！**记住：投出呆呆鸟后好人、坏鸭和鹈鹕全员立刻一起判负，呆呆鸟单人截胡赢！**在没有亲眼当面刀人/钻密道/吞人/验血铁证前，**绝不要投票给 ${tableDodoSuspects.join('、')}**（宁可改投其他真凶或弃票，留给警长/狼/鹈鹕去漫游阶段直接清理）！`
      : '',
    isDodoEnabledInRoom(engine) &&
    player.role !== 'dodo' &&
    (m.round || 1) === 1 &&
    endgameCount >= 6 &&
    !hardClues.length &&
    !tableRoleClashes.length
      ? `🛡️【首轮防呆呆鸟纪律】现在只是第1轮且还有${endgameCount}人存活，场上有【呆呆鸟】（被投出局立刻单人截胡赢，好人/坏鸭/鹈鹕全员判负）！在缺乏亲眼目击/侦探验血/神职对跳/加拿大自爆等铁证前，**绝不要因为某人发言略磕巴、路线有点乱或主动递软把柄就一窝蜂凑票放逐**——宁可先弃票（skip）保稳，留到自由活动让警长/坏鸭/鹈鹕试探清理！`
      : '',
    isGoodPlayer && (hasSingleSidedTableClaim || tableRoleClashes.length)
      ? `🧠【识破假消息与诈术】注意：坏鸭和鹈鹕会主动撒谎、悍跳侦探/警长发假查杀或假金水、甚至编造假目击泼脏水！听到单边指认（自称验出血手印/看见逃跑或钻密道）绝不无条件轻信——先核对有无真神职对跳、发言人路线有无漏洞、被指认者有无旁证，再决定信谁！`
      : '',
    player.role === 'detective'
      ? player.inspectedThisRound && detectiveInspectClue
        ? `🔍【侦探本轮真实查验结果】${detectiveInspectClue}（除该目标外，本轮你没验过其他人！）`
        : `🚨【侦探本轮查验状态(严禁编造!)】你本轮尚未查验任何人，手里没有任何血手印结果！严禁编造“我验了X号带血/无血”，老实报你的真实路线和所见即可！`
      : '',
    silencedAlerts.length ? silencedAlerts.map((a) => a.text).join('；') : '',
    contradictions.length ? `⚠️【房间位置矛盾】${contradictions.map((c) => c.text).join('；')}` : '',
    isDuckRole(player.role) && exposedWitnesses.length
      ? `⚠️【暴露风险】${exposedWitnesses.join('、')}看到了我行凶/钻密道，冷静质疑其说法，绝不承认！`
      : '',
    formatEnabledSpecialRoles(engine),
    (() => {
      if (player.ai.spottedFakeOf?.size) {
        const fakedNames = [...player.ai.spottedFakeOf];
        const revealedDead = (player.hardClues || [])
          .filter((c) => c.target && !aliveOthers.includes(c.target) && /当面解除变身|现出真身|当面变身/.test(c.text))
          .map((c) => c.target);
        if (revealedDead.length) {
          return `🎭【分身案已破】本轮假冒【${fakedNames.join('、')}】的变形鸭已经现出真身【${[...new Set(revealedDead)].join('、')}】并且已经阵亡了！真${fakedNames.join('、')}是被顶包的好人别误投，不要再说“有人顶了${revealedDead[0]}的脸”！`;
        }
        return `🎭【双重分身警报】我亲眼撞见过假冒【${fakedNames.join('、')}】的变形鸭！场上确定有变形鸭，别被顶包嫁祸骗了！`;
      }
      return tableTwinWarned.length
        ? `🎭【圆桌分身提醒】刚才有人通报出现过两个【${tableTwinWarned.join('、')}】，小心变形鸭顶包嫁祸，别盲投被冒充的号位！`
        : '';
    })(),
    myOwnLastSpeech ? `📌【我刚才的发言表态(投票尽量言行一致)】“${myOwnLastSpeech}”` : '',
    duckAlibiGuide,
    duckTeamSync,
    deceptionBrief,
    player.ai.playbook?.meetingSummary || player.ai.playbook?.summary
      ? `【私密策略】${player.ai.playbook.meetingSummary || player.ai.playbook.summary}`
      : '',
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
        ? `${m.reporterName}在${m.location}发现${m.victimName}遇害并报尸报警（不是去大厅拍铜铃）${
            m.deathCause === 'bomb' ? '（死因：定时炸弹爆炸！炸弹会击鼓传花传递，说明场上有炸弹王）' : ''
          }`
        : `${m.reporterName}拍紧急会议铃`
    }`,
    m.canadianTrigger && m.reporterId === player.id
      ? `🚨【加拿大1秒自爆急救辩解指南】你刚才${
          m.deathCause === 'swallow' ? '吞掉' : m.deathCause === 'bomb' ? '炸死' : '刀中'
        }了加拿大(${m.victimName})，被系统强制1秒自动报警！想活下来必须冷静按以下话术圆谎：①咬死自己是刚推门看到尸体“主动点报警”的好人，绝不露怯、绝不说“怎么突然自动拉会了”；②立刻顺着你真实路过的房间编一条合情理的假目击甩锅（如“刚进${m.location}见尸体，瞥见某活人往隔壁方向溜走”）；③若有人怀疑你“刀/吞中加拿大自爆”，直接反击“尸体又不会亮身份，谁证明${m.victimName}是加拿大了？正常报个尸就硬扣加拿大帽子，急着抗推我的人才最可疑”！`
      : '',
    player.role === 'canadian' && m.reason === 'body'
      ? `🍁【加拿大独家视角】你才是场上唯一真加拿大且你还活着！所以本轮倒地的【${m.victimName}】100% 不是加拿大，绝不可能是“触发加拿大1秒自动报警”！如果报尸人【${m.reporterName}】故意装慌结巴、像刀中加拿大自爆一样求别投，他极可能是装自爆钓鱼的【呆呆鸟】！你可以明确点破“${m.victimName}不可能是加拿大，小心${m.reporterName}是呆呆鸟装自爆骗票”——**切忌把票投给这种装自爆的呆呆鸟（投出他呆呆鸟立刻独赢！），把焦点和票转向真正可疑的狼或先弃票！**`
      : '',
    player.role === 'dodo' && m.reason === 'body' && m.reporterId === player.id
      ? m.deathCause === 'bomb'
        ? `🃏【呆呆鸟高级钓鱼·装心虚炸弹王！】你刚主动报了被炸飞的 ${m.victimName}！别喊“投我吧”露馅，要装得像拼命洗白却越描越黑的炸弹王（结巴辩称自己路过贴近过死者但硬说没埋弹、路线略带矛盾），诱骗大家以为抓到真炸弹王投你！`
        : `🃏【呆呆鸟高级钓鱼·装刀中加拿大！】你刚主动抢报了 ${m.victimName} 的尸体！别喊“投我没意见”这种一眼假的送票词，要装作“不小心刀中加拿大被迫自爆、强装镇定却路线说不圆还乱甩锅”的狼人，诱骗大家把你当真凶投出去！`
      : '',
    `【我本轮走过的房间】${player.ai.roomHistory.slice(-8).join(' → ') || '红毯宴会厅'}`,
    recentSightings.length ? `【我刚才见过的玩家】${recentSightings.join('，')}` : '',
    formattedClues.length ? `【我的重点见闻】${formattedClues.join('；')}` : '',
    coTravelNames.length ? `【曾经同行一段】${coTravelNames.join('、')}。多人可以同时同行；只为自己看见的路段作证。` : '',
    trustedNames.length ? `【个人信任倾向】${trustedNames.join('、')}。这项分数不能证明案发时的位置。` : '',
    priorRoundsText ? `📜【前轮会议完整记录(全员听过，严禁失忆)】\n${priorRoundsText}` : '',
    player.ai.roundMemory?.length ? `【我的跨轮账本】${player.ai.roundMemory.slice(-3).join('；')}` : '',
    `【本轮已听发言（直呼号数回应，严禁报秒数、严禁模糊用“你”）】\n${
      m.transcript.slice(-12).map((t) => `${t.speakerName}: ${t.text}`).join('\n') || '（我是首位发言，请简明报出案情/走过的房间和所见）'
    }`,
    followUp
      ? `🔥【自由追问/回应轮（第${(m.followUpCount || 0) + 1}/${MAX_FOLLOWUP_SPEECHES}句 · 20~48字直击焦点！）】${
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
  const thMatch = text.match(/心声[:：]\s*([^\n]+)/);
  const spStart = text.match(/^\s*发言[:：]\s*/m);
  let speech = '';
  if (spStart) {
    const after = text.slice(spStart.index + spStart[0].length);
    const nextThought = after.search(/\n\s*(心声|思考)[:：]/);
    speech = (nextThought >= 0 ? after.slice(0, nextThought) : after).replace(/\r?\n+/g, ' ').trim();
  } else if (!/(?:心声|思考)[:：]/.test(text)) {
    speech = text.replace(/\r?\n+/g, ' ');
  }
  let thought = thMatch ? thMatch[1].trim() : '梳理路线再定票';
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
  thought = thought.replace(/^["'「“]+|["'」”]+$/g, '').slice(0, 56);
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
      clauses.some((c) => /^\s*(?:其实)?我(?:就是|真是|确实是|本来就是|是)(?:坏鸭|变形鸭|炸弹王)(?![吗么？?])/.test(c))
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
  const spMatch = s.match(/^\s*发言[:：]\s*/m);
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
      { maxTokens: 320, temperature: 0.45, timeoutMs: MEETING_SPEECH_TIMEOUT_MS }
    )
      .then(({ content, firstTokenMs, totalMs }) => {
        if (!String(content || '').trim()) {
          console.warn(`[LLM-PREFETCH-EMPTY] ${player.name} (${totalMs || 0}ms)`);
          return { ...fallback, latencyMs: totalMs || 1, source: 'local' };
        }
        return finalizeLlmSpeech(content, player, engine, fallback, firstTokenMs || totalMs);
      })
      .catch((err) => {
        console.warn(`[LLM-PREFETCH-ERR] ${player.name}: ${String(err?.message || err || 'unknown').slice(0, 120)}`);
        return { ...fallback, latencyMs: 1, source: 'local' };
      });

    this.prefetchCache.set(player.id, { promise, transcriptLen: tLen, whisperAt });
  }

  async generateSpeechStream(player, engine, onPartial = () => {}, options = {}) {
    const followUp = options?.followUp || null;
    const aliveOthers = engine.players
      .filter((p) => p.alive && p.id !== player.id)
      .map((p) => p.name);
    const fallback = followUp
      ? this.runLocalFollowUp(player, engine, aliveOthers, followUp)
      : this.runLocalDebate(player, engine, aliveOthers);

    if (!followUp) {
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
    }

    const cfg = engine.getPlayerLlmConfig ? engine.getPlayerLlmConfig(player) : null;
    if (!hasValidLlmConfig(cfg)) {
      onPartial(fallback.speech);
      return { ...fallback, latencyMs: 1, source: 'local' };
    }

    const ctx = buildCompactContext(player, engine, aliveOthers, followUp);
    let lastPublishedPreview = '';
    try {
      const { content, firstTokenMs, totalMs } = await streamChatCompletion(
        cfg,
        [
          { role: 'system', content: SPEECH_SYSTEM_PROMPT },
          { role: 'user', content: ctx }
        ],
        {
          maxTokens: followUp ? 220 : 320,
          temperature: 0.45,
          timeoutMs: MEETING_SPEECH_TIMEOUT_MS,
          onDelta: (_delta, full) => {
            const preview = extractSafeLiveSpeechPreview(full, player, engine);
            if (preview && preview !== lastPublishedPreview) {
              lastPublishedPreview = preview;
              onPartial(preview);
            }
          }
        }
      );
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

      const ctx = buildCompactContext(player, engine, aliveOthers);
      try {
        const { content, latencyMs } = await fastSingleCompletion(
          cfg,
          [
            { role: 'system', content: FAST_VOTE_SYSTEM_PROMPT },
            { role: 'user', content: ctx }
          ],
          { maxTokens: 100, temperature: 0.15, timeoutMs: FAST_VOTE_TIMEOUT_MS }
        );
        const clean = String(content || '').trim();
        const lines = clean.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
        const voteLine = clean.match(/投票[:：]\s*([^\n]+)/)?.[1] || lines[lines.length - 1] || clean;
        const llmReasonLine = lines.length > 1 ? lines.slice(0, -1).join(' ') : '';
        const matched = matchNameOrSeat(voteLine, aliveOthers);
        let targetName = /skip|弃票/i.test(voteLine) && !matched ? 'skip' : matched || fallbackName;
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
      const cleanClue = rawClue.split(/[（(]/)[0].replace(/[！!。，,]+$/, '').trim();
      return {
        thought: `铁证直出${hardSuspect}`,
        speech: `${sheriffClaim}我${cleanClue}！铁票出${hardSuspect}。`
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
