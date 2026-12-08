export const TICK_RATE = 30;
export const PLAYER_RADIUS = 22;
export const PLAYER_SPEED = 210; // px/sec

export const KILL_RANGE = 95;
export const REPORT_RANGE = 145;
export const TASK_RANGE = 95;
export const TASK_BAR_BATCH_SIZE = 4;
export const VENT_RANGE = 85;
export const KILL_SOUND_RANGE = 560;
export const TASK_DURATION_SEC = 2.4;
export const KILL_COOLDOWN_SEC = 24;
export const OPENING_KILL_LOCK_SEC = 16;
export const MORPH_COOLDOWN_SEC = 26;
export const MORPH_DURATION_SEC = 14;
export const MORPH_REMEMBER_MS = 2500;
export const MORPH_REMEMBER_RANGE = 250;
export const BOMB_FUSE_SEC = 12;
export const BOMB_PASS_COOLDOWN_MS = 2200;
export const INSPECT_COOLDOWN_SEC = 16;
export const PELICAN_EAT_COOLDOWN_SEC = 26;
export const EMERGENCY_COOLDOWN_SEC = 18;
export const LIGHTS_AUTO_RESTORE_SEC = 45;
export const CRISIS_DURATION_SEC = 40;
export const CRISIS_VALVE_HOLD_SEC = 1.5;
export const SABOTAGE_COOLDOWN_SEC = 32;
export const DOOR_LOCK_DURATION_SEC = 8;
export const DOOR_LOCK_COOLDOWN_SEC = 22;
export const ROAM_CHAT_RANGE = 310;
export const ROAM_CHAT_COOLDOWN_MS = 10500;
export const ROAM_CHAT_LLM_TIMEOUT_MS = 4200;
export const VOICE_PROXIMITY_RANGE = 520;
export const LIGHTS_VISION_RADIUS = 175;
export const NORMAL_VISION_RADIUS = 470;
export const DUCK_VISION_RADIUS = 560;
export const BIRDWATCHER_XRAY_RADIUS = 320;
export const BIRDWATCHER_LIGHTS_XRAY_RADIUS = 175;
export const HIDDEN_BODY_STEP_RANGE = 52;

export const ALERT_BANNER_MS = 3200;
export const HUMAN_TURN_SEC = 35;
export const VOTE_DURATION_SEC = 45;
export const EJECT_DURATION_MS = 5500;
export const RECONNECT_GRACE_MS = 45000;
export const COACH_WHISPERS_PER_ROUND = 1;

export const TACTICAL_LLM_TIMEOUT_MS = 3200;
export const MEETING_SPEECH_TIMEOUT_MS = 18000;
export const FAST_VOTE_TIMEOUT_MS = 15000;
export const MODEL_TEST_TIMEOUT_MS = 30000;

// 8 authentic Bilibili @ZipZipPipe《大AI和小AI们》Q-version AI-Girl skins (CC BY-NC-SA 4.0, non-commercial)
export const PLAYER_COLORS = [
  { hex: '#38bdf8', id: 'deepseek', name: 'DeepSeek·鲸鱼娘', tag: '蓝发鲸尾女仆 · 蓝色大肥鱼' },
  { hex: '#fb923c', id: 'claude', name: 'Claude·向日葵娘', tag: '橘发持书长裙 · 严谨大小姐' },
  { hex: '#e2e8f0', id: 'gpt', name: 'GPT·白龙娘', tag: '白发龙角双翼 · 初代白龙王' },
  { hex: '#a855f7', id: 'gemini', name: 'Gemini·星空猫娘', tag: '异瞳猫耳猫尾 · 璀璨四角星' },
  { hex: '#c7d2fe', id: 'kimi', name: 'Kimi·月光棱镜娘', tag: '银发乐谱礼裙 · 长笛三棱镜' },
  { hex: '#64748b', id: 'glm', name: '智谱GLM·小Z娘', tag: '黑发狐耳哥特女仆 · 手抱 Z 典籍' },
  { hex: '#6366f1', id: 'qwen', name: '千问·青花大小姐', tag: '蓝紫长辫折扇 · 青花瓷提包' },
  { hex: '#facc15', id: 'grok', name: 'Grok·吸血鬼战斧', tag: '金发双马尾 · 巨型 X 战斧' }
];

export const PLAYER_HATS = [
  { id: 'none', label: '原版头饰' },
  { id: 'detective', label: '侦探帽' },
  { id: 'tophat', label: '高礼帽' },
  { id: 'crown', label: '皇冠' },
  { id: 'beret', label: '贝雷帽' },
  { id: 'cap', label: '鸭舌帽' },
  { id: 'visor', label: '护目镜' },
  { id: 'bow', label: '蝴蝶结' }
];

export const QUICK_SHOUTS = [
  { id: 'follow', key: '1', text: '跟我一起走！', intent: 'group' },
  { id: 'task', key: '2', text: '我在做任务，帮我看着！', intent: 'alibi' },
  { id: 'sus', key: '3', text: '刚才有人鬼鬼祟祟！', intent: 'warn' },
  { id: 'help', key: '4', text: '停电了快去修电闸！', intent: 'power' }
];

export const SPECIAL_ROLE_IDS = [
  'sheriff',
  'detective',
  'canadian',
  'celebrity',
  'birdwatcher',
  'morphling',
  'demolitionist',
  'professional',
  'pelican',
  'dodo'
];

export function createDefaultEnabledRoles(enabled = true) {
  const out = {};
  for (const id of SPECIAL_ROLE_IDS) out[id] = Boolean(enabled);
  return out;
}

export const LOBBY_PRESETS = [
  {
    id: 'classic',
    label: '⚖️ 经典平衡',
    totalPlayers: 6,
    duckCount: 1,
    enabledRoles: {
      sheriff: true,
      detective: true,
      canadian: true,
      celebrity: true,
      birdwatcher: true,
      morphling: true,
      demolitionist: true,
      professional: true,
      pelican: true,
      dodo: true
    }
  },
  {
    id: 'logic',
    label: '🔍 纯逻辑',
    totalPlayers: 6,
    duckCount: 1,
    enabledRoles: {
      sheriff: true,
      detective: true,
      canadian: true,
      celebrity: true,
      birdwatcher: true,
      morphling: true,
      demolitionist: false,
      professional: true,
      pelican: false,
      dodo: false
    }
  },
  {
    id: 'chaos',
    label: '🔥 8人大乱斗',
    totalPlayers: 8,
    duckCount: 2,
    enabledRoles: {
      sheriff: true,
      detective: true,
      canadian: true,
      celebrity: true,
      birdwatcher: true,
      morphling: true,
      demolitionist: true,
      professional: true,
      pelican: true,
      dodo: true
    }
  },
  {
    id: 'pure',
    label: '🥚 极简原味',
    totalPlayers: 6,
    duckCount: 1,
    enabledRoles: {
      sheriff: false,
      detective: false,
      canadian: false,
      celebrity: false,
      birdwatcher: false,
      morphling: false,
      demolitionist: false,
      professional: false,
      pelican: false,
      dodo: false
    }
  }
];

export const ROLES = {
  goose: {
    id: 'goose',
    name: '平民',
    faction: 'goose',
    color: '#38bdf8',
    canKill: false,
    canVent: false,
    canSabotage: false,
    desc: '每只鹅 6 个任务，全场任务做满即胜；或清除所有坏鸭并除掉鹈鹕也能获胜！'
  },
  sheriff: {
    id: 'sheriff',
    name: '警长',
    faction: 'goose',
    color: '#60a5fa',
    canKill: true,
    canVent: false,
    canSabotage: false,
    desc: '好人阵营正义带刀！刀中坏鸭或呆呆鸟立大功，但误杀好人会当场双双暴毙！'
  },
  canadian: {
    id: 'canadian',
    name: '加拿大',
    faction: 'goose',
    color: '#2dd4bf',
    canKill: false,
    canVent: false,
    canSabotage: false,
    desc: '好人阵营最强陷阱！谁敢刀你、炸死你或吞掉你，1 秒后系统自动强制由凶手本人自爆报警！'
  },
  detective: {
    id: 'detective',
    name: '侦探',
    faction: 'goose',
    color: '#34d399',
    canKill: false,
    canVent: false,
    canSabotage: false,
    canInspect: true,
    desc: '每轮可查验 1 名玩家本轮是否行凶（查出血手印或清白），圆桌报查杀带队！'
  },
  celebrity: {
    id: 'celebrity',
    name: '网红',
    faction: 'goose',
    color: '#f472b6',
    canKill: false,
    canVent: false,
    canSabotage: false,
    desc: '遇害瞬间全体存活好人立刻收到“网红已死”精确时刻提示（不告地点，坏鸭和中立收不到），打造黄金时间证人！'
  },
  birdwatcher: {
    id: 'birdwatcher',
    name: '观鸟者',
    faction: 'goose',
    color: '#22d3ee',
    canKill: false,
    canVent: false,
    canSabotage: false,
    canXray: true,
    desc: '可穿透一堵内墙或锁门窥视相邻房间动向（320px），专克锁门暗杀与隔墙伏击！'
  },
  duck: {
    id: 'duck',
    name: '坏鸭',
    faction: 'duck',
    color: '#f43f5e',
    canKill: true,
    canVent: true,
    canSabotage: true,
    desc: '暗杀好人、钻地下密道制造不在场证明、拉停电或引发失火危机，把好人清到人数持平即赢！'
  },
  morphling: {
    id: 'morphling',
    name: '变形鸭',
    faction: 'duck',
    color: '#e879f9',
    canKill: true,
    canVent: true,
    canSabotage: true,
    canMorph: true,
    desc: '和任意好人待在一起约 2.5 秒即可记住对方样貌（可记住多人），躲在无人处变身成任意已记样貌持续 14 秒嫁祸！'
  },
  demolitionist: {
    id: 'demolitionist',
    name: '炸弹王',
    faction: 'duck',
    color: '#fb923c',
    canKill: true,
    canVent: true,
    canSabotage: true,
    canBomb: true,
    desc: '偷偷给目标装上 12 秒定时炸弹（持弹者和坏鸭阵营看得见）！中弹者会满图传炸弹玩击鼓传花，倒计时归零当场炸飞！'
  },
  professional: {
    id: 'professional',
    name: '专业杀手',
    faction: 'duck',
    color: '#be123c',
    canKill: true,
    canVent: true,
    canSabotage: true,
    hidesBodies: true,
    desc: '刀杀目标后尸体对好人完全隐身，只有好人走到尸体脚下踩中时才会自动触发报警！'
  },
  dodo: {
    id: 'dodo',
    name: '呆呆鸟',
    faction: 'neutral',
    color: '#facc15',
    canKill: false,
    canVent: false,
    canSabotage: false,
    desc: '中立乐子人！演得像坏鸭一样骗大家在圆桌投票把你放逐出去，立刻单人独赢！'
  },
  pelican: {
    id: 'pelican',
    name: '鹈鹕',
    faction: 'neutral',
    color: '#a78bfa',
    canKill: false,
    canVent: false,
    canSabotage: false,
    canEat: true,
    desc: '中立大胃王！把活人整只吞进肚子不留尸体；开会前被杀全员吐出复活。吞光所有人，或只剩 1 个无反击能力的对手（无坏鸭、无警长）即单人独赢！'
  }
};

export function isDuckRole(roleId) {
  return ROLES[roleId]?.faction === 'duck';
}

export const PERSONA_PRESETS = [
  {
    id: 'calm_detective',
    label: '🔍 冷静推理',
    style: '冷静理智，喜欢通过房间位置、谁和谁一起走来理清谁有不在场证明'
  },
  {
    id: 'hothead',
    label: '🔥 直爽急性子',
    style: '说话直接干脆，觉得谁行为可疑就直接点出来追问，不喜欢绕弯子'
  },
  {
    id: 'team_player',
    label: '🤝 抱团稳健',
    style: '喜欢拉人结伴做任务互相作证，圆桌优先把可信好人保下来再排坑'
  },
  {
    id: 'sarcastic',
    label: '😏 爱试探调侃',
    style: '说话轻松带点调侃，擅长顺着别人的漏洞反问试探反应'
  },
  {
    id: 'tea_actor',
    label: '🎭 擅长演戏',
    style: '表面随和爱装无辜，拿坏鸭或呆呆鸟时很会顺着局势借力打力'
  },
  {
    id: 'pragmatic',
    label: '🧊 话少务实',
    style: '言简意赅不讲废话，只摆最关键的房间见闻和投票态度'
  }
];

export const AI_CAST = [
  { id: 'deepseek', name: 'DeepSeek', color: '#38bdf8', hat: 'none', persona: '冷静理智，习惯先听清每个号去了哪、跟谁同行，再抓房间逻辑矛盾' },
  { id: 'claude', name: 'Claude', color: '#fb923c', hat: 'none', persona: '温和沉稳，说话有条理，擅长从细节里判断谁在掩饰' },
  { id: 'gpt', name: 'GPT', color: '#e2e8f0', hat: 'none', persona: '热心爱带队，喜欢主动组织大家报位置、互相作证、统一票型' },
  { id: 'gemini', name: 'Gemini', color: '#a855f7', hat: 'none', persona: '思维跳脱带点幽默感，喜欢试探发言含糊的人' },
  { id: 'kimi', name: 'Kimi', color: '#c7d2fe', hat: 'none', persona: '记性极好，会结合上一轮谁保过谁、谁投过谁来做判断' },
  { id: 'glm', name: '智谱GLM', color: '#64748b', hat: 'none', persona: '沉着干练，重视铁证与动线交叉核验，不轻信口头担保' },
  { id: 'qwen', name: '千问', color: '#6366f1', hat: 'none', persona: '注重细节，特别留意谁停电不修闸、谁总在案发房间附近晃悠' },
  { id: 'grok', name: 'Grok', color: '#facc15', hat: 'none', persona: '性格直爽敢硬刚，怀疑谁就直接点名对线，绝不和稀泥' }
];
