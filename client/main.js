import { ROOMS, WORLD_H, WORLD_W } from '../shared/manorMap.js';
import {
  createDefaultEnabledRoles,
  isDuckRole,
  KILL_SOUND_RANGE,
  LIGHTS_VISION_RADIUS,
  LOBBY_PRESETS,
  MODEL_TEST_TIMEOUT_MS,
  NORMAL_VISION_RADIUS,
  PERSONA_PRESETS,
  PLAYER_COLORS,
  SPECIAL_ROLE_IDS
} from '../shared/protocol.js';
import { getBigPortraitUrl, getCharacterUrl, getSkinByColor } from './assets.js';
import { ManorAudio } from './audio.js';
import { ManorRenderer2D } from './renderer2d.js';

const STORAGE_LLM = 'manor_goose_duck_my_llm_v2';
const STORAGE_SESSION_KEY = 'manor_goose_duck_session_key_v1';
const STORAGE_SESSION_PROVIDER_KEYS = 'manor_goose_duck_session_provider_keys_v1';
const STORAGE_SAVED_PROVIDER_KEYS = 'manor_goose_duck_saved_provider_keys_v1';
const STORAGE_REMEMBER_KEY = 'manor_goose_duck_remember_key_v1';
const STORAGE_PERSONA = 'manor_goose_duck_persona_v2';
const STORAGE_NICKNAME = 'manor_goose_duck_nick_v1';
const STORAGE_SID = 'manor_goose_duck_sid_v1';
const STORAGE_TOKEN = 'manor_goose_duck_tok_v1';
const STORAGE_COACH_HINT = 'manor_goose_duck_coach_hint_v1';

const renderer = new ManorRenderer2D(
  document.getElementById('game-canvas'),
  document.getElementById('minimap-canvas')
);
const audio = new ManorAudio();

const els = {
  portal: document.getElementById('portal-screen'),
  portalPublic: document.getElementById('portal-public'),
  btnCreateRoom: document.getElementById('btn-create-room'),
  portalJoinForm: document.getElementById('portal-join-form'),
  portalRoomCode: document.getElementById('portal-room-code'),
  portalError: document.getElementById('portal-error'),
  btnRefreshRooms: document.getElementById('btn-refresh-rooms'),
  portalRoomList: document.getElementById('portal-room-list'),
  lobby: document.getElementById('lobby-screen'),
  lobbyRoomCode: document.getElementById('lobby-room-code'),
  btnLeaveRoom: document.getElementById('btn-leave-room'),
  toggleRoomPublic: document.getElementById('toggle-room-public'),
  hostRoleBadge: document.getElementById('host-role-badge'),
  roamHud: document.getElementById('roam-hud'),
  alertScreen: document.getElementById('alert-screen'),
  meetingScreen: document.getElementById('meeting-screen'),
  ejectScreen: document.getElementById('eject-screen'),
  summaryScreen: document.getElementById('summary-screen'),
  avatarPreviewImg: document.getElementById('avatar-preview-img'),
  avatarPreviewName: document.getElementById('avatar-preview-name'),
  avatarPreviewTag: document.getElementById('avatar-preview-tag'),
  colorPicker: document.getElementById('color-picker'),
  personaPresets: document.getElementById('persona-presets'),
  playerPersona: document.getElementById('player-persona'),
  myLlmToggle: document.getElementById('my-llm-toggle'),
  myLlmDrawer: document.getElementById('my-llm-drawer'),
  myBaseUrl: document.getElementById('my-base-url'),
  myModel: document.getElementById('my-model'),
  myModelSelect: document.getElementById('my-model-select'),
  btnFetchModels: document.getElementById('btn-fetch-models'),
  myThinkingEffort: document.getElementById('my-thinking-effort'),
  btnProbeThinking: document.getElementById('btn-probe-thinking'),
  myApiKey: document.getElementById('my-api-key'),
  myRememberKey: document.getElementById('my-remember-key'),
  btnClearKey: document.getElementById('btn-clear-key'),
  httpKeyWarning: document.getElementById('http-key-warning'),
  btnTestLlm: document.getElementById('btn-test-llm'),
  llmTestStatus: document.getElementById('llm-test-status'),
  totalPlayers: document.getElementById('total-players'),
  duckCount: document.getElementById('duck-count'),
  lobbyPresets: document.getElementById('lobby-presets'),
  rolePoolChips: document.getElementById('role-pool-chips'),
  toggleSpectator: document.getElementById('toggle-spectator'),
  toggleShareHostLlm: document.getElementById('toggle-share-host-llm'),
  btnStart: document.getElementById('btn-start'),
  btnReady: document.getElementById('btn-ready'),
  btnCopyLink: document.getElementById('btn-copy-link'),
  humansOnline: document.getElementById('humans-online'),
  lobbyChatList: document.getElementById('lobby-chat-list'),
  lobbyChatForm: document.getElementById('lobby-chat-form'),
  lobbyChatInput: document.getElementById('lobby-chat-input'),
  hudTaskPct: document.getElementById('hud-task-pct'),
  hudTaskFill: document.getElementById('hud-task-fill'),
  hudAvatarFrame: document.getElementById('hud-avatar-frame'),
  hudAvatarImg: document.getElementById('hud-avatar-img'),
  hudRoleName: document.getElementById('hud-role-name'),
  hudRoomName: document.getElementById('hud-room-name'),
  hudSkillPills: document.getElementById('hud-skill-pills'),
  hudAiStatus: document.getElementById('hud-ai-status'),
  hudDetailDrawer: document.getElementById('hud-detail-drawer'),
  btnHudDetail: document.getElementById('btn-hud-detail'),
  hudAiThought: document.getElementById('hud-ai-thought'),
  hudAiPlaybook: document.getElementById('hud-ai-playbook'),
  hudMyTasks: document.getElementById('hud-my-tasks'),
  crisisBanner: document.getElementById('crisis-banner'),
  celebrityBanner: document.getElementById('celebrity-banner'),
  lightsBanner: document.getElementById('lights-banner'),
  duelBanner: document.getElementById('duel-banner'),
  bombBanner: document.getElementById('bomb-banner'),
  bellyBanner: document.getElementById('belly-banner'),
  roamChatFeed: document.getElementById('roam-chat-feed'),
  coachWhisperBar: document.getElementById('coach-whisper-bar'),
  whisperPopover: document.getElementById('whisper-popover'),
  btnWhisperToggle: document.getElementById('btn-whisper-toggle'),
  whisperBadge: document.getElementById('whisper-badge'),
  whisperAck: document.getElementById('whisper-ack'),
  roamWhisperForm: document.getElementById('roam-whisper-form'),
  roamWhisperQuick: document.querySelector('.whisper-quick-row[data-target="roam"]'),
  roamWhisperInput: document.getElementById('roam-whisper-input'),
  roamWhisperBtn: document.getElementById('roam-whisper-btn'),
  godHint: document.getElementById('god-hint'),
  guessWaitingBanner: document.getElementById('guess-waiting-banner'),
  btnGuessReveal: document.getElementById('btn-guess-reveal'),
  elimChoiceModal: document.getElementById('elim-choice-modal'),
  btnElimGuess: document.getElementById('btn-elim-guess'),
  btnElimReveal: document.getElementById('btn-elim-reveal'),
  btnMeetReveal: document.getElementById('btn-meet-reveal'),
  btnMeetLobby: document.getElementById('btn-meet-lobby'),
  btnCoachReplay: document.getElementById('btn-coach-replay'),
  coachReplayDrawer: document.getElementById('coach-replay-drawer'),
  coachReplayCanvas: document.getElementById('coach-replay-canvas'),
  replayCaption: document.getElementById('replay-caption'),
  replayFramesList: document.getElementById('replay-frames-list'),
  btnReplayClose: document.getElementById('btn-replay-close'),
  btnReplayPrev: document.getElementById('btn-replay-prev'),
  btnReplayPlay: document.getElementById('btn-replay-play'),
  btnReplayNext: document.getElementById('btn-replay-next'),
  sumSwingsSec: document.getElementById('sum-swings-sec'),
  sumSwings: document.getElementById('sum-swings'),
  spectatorBar: document.getElementById('spectator-bar'),
  specDirectorStatus: document.getElementById('spec-director-status'),
  specSeatPills: document.getElementById('spec-seat-pills'),
  specSplitPrompt: document.getElementById('spec-split-prompt'),
  specSplitText: document.getElementById('spec-split-text'),
  btnSplitA: document.getElementById('btn-split-a'),
  btnSplitB: document.getElementById('btn-split-b'),
  btnSplitBoth: document.getElementById('btn-split-both'),
  btnTts: document.getElementById('btn-tts'),
  btnMute: document.getElementById('btn-mute'),
  btnLobby: document.getElementById('btn-lobby'),
  alertIcon: document.getElementById('alert-icon'),
  alertTitle: document.getElementById('alert-title'),
  alertSub: document.getElementById('alert-sub'),
  meetTitle: document.getElementById('meet-title'),
  meetSub: document.getElementById('meet-sub'),
  meetPhasePill: document.getElementById('meet-phase-pill'),
  suspectGrid: document.getElementById('suspect-grid'),
  speakerBanner: document.getElementById('speaker-banner'),
  speakerPortraitWrap: document.getElementById('speaker-portrait-wrap'),
  speakerPortrait: document.getElementById('speaker-portrait'),
  speakerBannerText: document.getElementById('speaker-banner-text'),
  transcriptList: document.getElementById('transcript-list'),
  liveSpeechBox: document.getElementById('live-speech-box'),
  meetWhisperWrap: document.getElementById('meet-whisper-wrap'),
  meetPushHint: document.getElementById('meet-push-hint'),
  meetWhisperBadge: document.getElementById('meet-whisper-badge'),
  meetWhisperAck: document.getElementById('meet-whisper-ack'),
  meetWhisperForm: document.getElementById('meet-whisper-form'),
  meetWhisperQuick: document.querySelector('.whisper-quick-row[data-target="meet"]'),
  meetWhisperInput: document.getElementById('meet-whisper-input'),
  meetWhisperBtn: document.getElementById('meet-whisper-btn'),
  ghostChatWrap: document.getElementById('ghost-chat-wrap'),
  ghostChatList: document.getElementById('ghost-chat-list'),
  ghostChatForm: document.getElementById('ghost-chat-form'),
  ghostChatInput: document.getElementById('ghost-chat-input'),
  ejectIcon: document.getElementById('eject-icon'),
  ejectTitle: document.getElementById('eject-title'),
  ejectSub: document.getElementById('eject-sub'),
  ejectVotes: document.getElementById('eject-votes'),
  btnSumCopy: document.getElementById('btn-sum-copy'),
  btnSumLobby: document.getElementById('btn-sum-lobby'),
  btnSumRematch: document.getElementById('btn-sum-rematch'),
  sumGuestWait: document.getElementById('sum-guest-wait'),
  sumWinners: document.getElementById('sum-winners'),
  sumTimeline: document.getElementById('sum-timeline'),
  coachNickname: document.getElementById('coach-nickname'),
  duckHint: document.getElementById('duck-hint'),
  alertReporter: document.getElementById('alert-reporter'),
  ejectSeal: document.getElementById('eject-seal'),
  ejectDoor: document.getElementById('eject-door'),
  ejectPortrait: document.getElementById('eject-portrait'),
  coachHint: document.getElementById('coach-hint'),
  coachHintClose: document.getElementById('coach-hint-close'),
  tableCenterPlaque: document.getElementById('table-center-plaque')
};

// Exact phrases agreed with the server's whisper interpreter (contract item 2) — do not reword.
const ORB_PHRASE = {
  kill: '找机会刀落单的人',
  lights: '现在拉闸停电',
  door: '锁门困住落单的人',
  bell: '去拍铃开会',
  bomb: '给落单的人埋炸弹',
  morph: '变形成别人去嫁祸',
  inspect: '去验最可疑的人',
  swallow: '找落单的人吞掉',
  tasks: '专心做任务'
};

const ROAM_INTENT_TAG = {
  buddy_up: '抱团',
  escort_task: '放风',
  check_alibi: '对账',
  warn_suspect: '提醒',
  watch_cams: '监控',
  split_search: '分工',
  keep_distance: '避嫌',
  lure_isolate: '邀约',
  rally_bell: '摇人',
  power_team: '修灯',
  duck_divert: '🤫声东击西',
  duck_ambush: '🤫围猎',
  duck_alibi: '🤫串供',
  duck_frame: '🤫嫁祸',
  duck_reply: '🤫暗号',
  team: '抱团',
  vouch: '放风',
  power: '修灯',
  accuse: '避嫌',
  reply: '回应'
};

let ws = null;
let clientId = null;
let latestState = null;
let activeRoomCode = '';
let manualLeave = false;
let reconnectTimer = null;
let portalRefreshTimer = null;
let hydratedRoomCode = '';
let myColor = PLAYER_COLORS[0].hex;
let whisperOpen = false;
let detailOpen = false;
let lastTranscriptKey = '';
let renderedTranscriptIds = new Set();
let lastSuspectGridKey = '';
let lastEjectKey = '';
let lastMyTasksKey = '';
let lastSkillPillsKey = '';
let lastHumansOnlineKey = '';
let lastLobbyChatKey = '';
let lastRoamChatKey = '';
let lastGhostChatKey = '';
let toastEl = null;
let toastTimer = null;

function showToast(message, durationMs = 2000) {
  const text = String(message || '').trim();
  if (!text) return;
  if (!toastEl) {
    toastEl = document.createElement('div');
    toastEl.className = 'app-toast hidden';
    toastEl.setAttribute('role', 'status');
    document.body.appendChild(toastEl);
  }
  toastEl.textContent = text;
  toastEl.classList.remove('hidden');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toastEl?.classList.add('hidden');
  }, Math.max(800, durationMs));
}
let lastAlertKey = '';
let coachHintChecked = false;
let spokenIds = new Set();
let lastSummaryAt = 0;
const keys = new Set();
// Per-match personal deduction notepad on the round table: '' -> 'good' -> 'sus' -> 'wolf'
const suspectNotes = new Map();
const NOTE_CYCLE = ['', 'good', 'sus', 'wolf'];
const NOTE_META = {
  '': { cls: 'none', txt: '+标' },
  good: { cls: 'good', txt: '好' },
  sus: { cls: 'sus', txt: '疑' },
  wolf: { cls: 'wolf', txt: '狼' }
};

// Dark-background readable text tint for low-luminance character colors (preserves canonical hex for asset lookup).
const READABLE_TEXT_COLOR = {
  '#64748b': '#a8b8cc',
  '#6366f1': '#99a3ff'
};
function readableColor(hex) {
  const norm = String(hex || '').toLowerCase();
  return READABLE_TEXT_COLOR[norm] || hex || '#f8f5f0';
}

// Face-focused circular bust portrait using the preloaded chibi sprite.
function avatarBustHtml(color, sizeClass, borderColor = readableColor(color), titleAttr = '') {
  const title = titleAttr ? ` title="${esc(titleAttr)}"` : '';
  return `<span class="avatar-crop ${sizeClass}" style="border-color:${borderColor}"${title}><img src="${getCharacterUrl(color)}" alt="" /></span>`;
}

// Seat indices onto the 8 painted chairs on round_table.png (0 = 12 o'clock, clockwise by 45 deg).
const CHAIR_SLOTS_BY_COUNT = {
  5: [0, 1, 3, 5, 7],
  6: [0, 1, 3, 4, 5, 7],
  7: [0, 1, 2, 3, 4, 5, 7],
  8: [0, 1, 2, 3, 4, 5, 6, 7]
};

// Unified line-icon set for HUD, meeting, spectator, and summary chrome.
const ICON_PATHS = {
  speech: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M8 9h8M8 13h5"/>',
  speechOff: '<path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="m9 8 6 6M15 8l-6 6"/>',
  sound: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>',
  mute: '<path d="M11 5 6 9H2v6h4l5 4z"/><path d="m22 9-6 6M16 9l6 6"/>',
  home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M10 21v-6h4v6"/>',
  list: '<path d="M9 6h12M9 12h12M9 18h12M4 6h.01M4 12h.01M4 18h.01"/>',
  earpiece: '<path d="M4 14v-2a8 8 0 0 1 16 0v2"/><rect x="3" y="13" width="4" height="6" rx="1.5"/><rect x="17" y="13" width="4" height="6" rx="1.5"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  blade: '<path d="m14.5 4.5 5 5-9.5 9.5-5.5.5.5-5.5z"/><path d="m12 7 5 5"/>',
  bomb: '<circle cx="11" cy="14" r="6.5"/><path d="m15.6 9.4 2.2-2.2"/><path d="M19.5 4v2M21.5 6h-2M17 3.5l.8 1.2"/>',
  star: '<path d="m12 3 2.7 5.5 6.1.9-4.4 4.3 1 6.1L12 17l-5.4 2.8 1-6.1-4.4-4.3 6.1-.9z"/>',
  mask: '<path d="M4 7c0-1.1.9-2 2-2h12a2 2 0 0 1 2 2v4a8 8 0 0 1-16 0z"/><path d="M8.5 10.5h2M13.5 10.5h2M9.5 14.5c1.5 1 3.5 1 5 0"/>',
  scan: '<path d="M4 8V5h3M17 5h3v3M20 16v3h-3M7 19H4v-3"/><circle cx="12" cy="10" r="2.5"/><path d="M8 16.5a4.5 4.5 0 0 1 8 0"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  swallow: '<path d="M20.5 12a8.5 8.5 0 1 1-8.5-8.5"/><path d="M12 3.5c2.2 2.8 2.2 5.7 0 8.5s-2.2 5.7 0 8.5"/><path d="M15 6h5v5"/>',
  belly: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="10" r="2.2"/><path d="M8.5 16.2a4 4 0 0 1 7 0"/>',
  bolt: '<path d="M13 2 4.5 13H12l-1 9 8.5-11H12z"/>',
  door: '<path d="M6 21V4a1 1 0 0 1 1-1h10a1 1 0 0 1 1 1v17"/><path d="M3 21h18"/><circle cx="14.5" cy="12" r=".9"/>',
  tasks: '<rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4.5h6"/><path d="m9 12 2 2 4-4M9 16.5h6"/>',
  bell: '<path d="M6 16h12l-1.3-2.2A5 5 0 0 1 16 11V9a4 4 0 0 0-8 0v2a5 5 0 0 1-.7 2.8z"/><path d="M10 19a2 2 0 0 0 4 0"/>',
  camera: '<rect x="3" y="6" width="14" height="12" rx="2"/><path d="m17 10 4-2.5v9L17 14"/>',
  users: '<circle cx="9" cy="8.5" r="3"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="16.5" cy="9.5" r="2.5"/><path d="M15.5 14.5a4.5 4.5 0 0 1 5 4.5"/>',
  shield: '<path d="M12 3 5 6v6c0 4.5 3 7.5 7 9 4-1.5 7-4.5 7-9V6z"/>',
  skip: '<path d="M5 6v12l8-6zM19 6v12"/>',
  route: '<circle cx="6" cy="18" r="2.2"/><circle cx="18" cy="6" r="2.2"/><path d="M8.2 18H13a3 3 0 0 0 0-6h-2a3 3 0 0 1 0-6h4.8"/>',
  film: '<rect x="3" y="5" width="18" height="14" rx="2"/><path d="M7 5v14M17 5v14M3 10h4M3 14h4M17 10h4M17 14h4"/>',
  hand: '<path d="M12 11V4.5a1.2 1.2 0 0 1 2.4 0V11M9.6 11V5.5a1.2 1.2 0 0 1 2.4 0M14.4 11V6.5a1.2 1.2 0 0 1 2.4 0V13a5.5 5.5 0 0 1-5.5 5.5h-1A4.5 4.5 0 0 1 6 15l-1.5-2.8a1.2 1.2 0 0 1 2-1.2L8 12.5V8a1.2 1.2 0 0 1 1.6-1.1"/>',
  target: '<circle cx="12" cy="12" r="7.5"/><circle cx="12" cy="12" r="3"/><path d="M12 2v3M12 19v3M2 12h3M19 12h3"/>',
  eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  replay: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 8v4.5l3 1.8"/>',
  mic: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5.5 11a6.5 6.5 0 0 0 13 0M12 17.5V21M9 21h6"/>',
  flame: '<path d="M12 3c2 3 5 5.2 5 9.5a5 5 0 0 1-10 0c0-2 .8-3.8 2-5.2.3 1.4 1.2 2.2 2.2 2.2C10.5 7.5 11 5 12 3z"/>',
  vote: '<path d="M4 13h16v6a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19z"/><path d="m9 9 2 2 4.5-4.5"/><path d="M7 13V5a1.5 1.5 0 0 1 1.5-1.5h7A1.5 1.5 0 0 1 17 5v8"/>',
  dead: '<path d="m7 7 10 10M17 7 7 17"/>',
  ghost: '<path d="M6 20V10a6 6 0 0 1 12 0v10l-3-2-3 2-3-2z"/><circle cx="10" cy="10" r=".9"/><circle cx="14" cy="10" r=".9"/>',
  scale: '<path d="M12 3v17M7 20h10M4 7h16"/><path d="m6 7-2.5 6h5zM18 7l-2.5 6h5z"/>',
  swords: '<path d="m5 19 14-14M15 5h4v4M5 5l14 14M9 5H5v4"/>'
};
function uiIcon(name, extraClass = '') {
  const cls = extraClass ? `ui-ico ${extraClass}` : 'ui-ico';
  return `<svg class="${cls}" viewBox="0 0 24 24" aria-hidden="true">${ICON_PATHS[name] || ''}</svg>`;
}
function hydrateStaticIcons() {
  for (const slot of document.querySelectorAll('.ico-slot[data-ico]')) {
    slot.innerHTML = uiIcon(slot.dataset.ico, 'ui-ico-sm');
  }
}

function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function getSessionId() {
  try {
    let sid = sessionStorage.getItem(STORAGE_SID);
    if (!sid) {
      sid = `u_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;
      sessionStorage.setItem(STORAGE_SID, sid);
    }
    return sid;
  } catch {
    return `u_${Math.random().toString(36).slice(2, 9)}`;
  }
}

function getAuthToken() {
  try {
    return sessionStorage.getItem(STORAGE_TOKEN) || '';
  } catch {
    return '';
  }
}

function saveAuthToken(token) {
  try {
    if (token) sessionStorage.setItem(STORAGE_TOKEN, token);
    else sessionStorage.removeItem(STORAGE_TOKEN);
  } catch {
    // ignore
  }
}

function rotateSessionIdentity() {
  try {
    sessionStorage.removeItem(STORAGE_SID);
    sessionStorage.removeItem(STORAGE_TOKEN);
  } catch {
    // ignore
  }
}

function loadRememberKeyPref() {
  try {
    return localStorage.getItem(STORAGE_REMEMBER_KEY) === '1';
  } catch {
    return false;
  }
}

let rememberApiKey = loadRememberKeyPref();
let lastSyncedKeySig = '';
let lastProviderKey = '';

function normalizeProviderKey(url) {
  return String(url || '').trim().replace(/\/+$/, '').toLowerCase();
}

function readProviderKeyMap() {
  const merged = {};
  try {
    if (rememberApiKey) {
      const saved = JSON.parse(localStorage.getItem(STORAGE_SAVED_PROVIDER_KEYS) || '{}');
      if (saved && typeof saved === 'object') Object.assign(merged, saved);
    }
    const sess = JSON.parse(sessionStorage.getItem(STORAGE_SESSION_PROVIDER_KEYS) || '{}');
    if (sess && typeof sess === 'object') Object.assign(merged, sess);
  } catch {
    // ignore
  }
  return merged;
}

let providerKeyMap = readProviderKeyMap();

function persistProviderKeyMap() {
  try {
    const clean = {};
    for (const [k, v] of Object.entries(providerKeyMap)) {
      if (k && typeof v === 'string' && v.trim()) clean[k] = v.trim();
    }
    providerKeyMap = clean;
    if (Object.keys(clean).length) {
      sessionStorage.setItem(STORAGE_SESSION_PROVIDER_KEYS, JSON.stringify(clean));
    } else {
      sessionStorage.removeItem(STORAGE_SESSION_PROVIDER_KEYS);
    }
    if (rememberApiKey && Object.keys(clean).length) {
      localStorage.setItem(STORAGE_SAVED_PROVIDER_KEYS, JSON.stringify(clean));
    } else {
      localStorage.removeItem(STORAGE_SAVED_PROVIDER_KEYS);
    }
  } catch {
    // ignore
  }
}

function loadMyLlm() {
  const base = {
    enabled: false,
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    apiKey: '',
    thinkingEffort: 'none'
  };
  try {
    const raw = localStorage.getItem(STORAGE_LLM);
    if (raw) {
      const saved = JSON.parse(raw);
      Object.assign(base, {
        enabled: Boolean(saved.enabled),
        baseUrl: saved.baseUrl || base.baseUrl,
        model: saved.model || base.model,
        thinkingEffort: saved.thinkingEffort || 'none'
      });
      if (base.model === 'deepseek-chat' && /^https:\/\/api\.deepseek\.com(?:\/v1)?\/?$/i.test(base.baseUrl)) {
        base.model = 'deepseek-flash';
        base.baseUrl = 'https://api.deepseek.com';
      }
      // Only load persisted apiKey from localStorage if user explicitly opted in; otherwise scrub legacy disk key.
      if (rememberApiKey && saved.apiKey) {
        base.apiKey = String(saved.apiKey);
      } else if (saved.apiKey) {
        sessionStorage.setItem(STORAGE_SESSION_KEY, String(saved.apiKey));
        localStorage.setItem(
          STORAGE_LLM,
          JSON.stringify({ enabled: base.enabled, baseUrl: base.baseUrl, model: base.model, thinkingEffort: base.thinkingEffort })
        );
      }
    }
    const pKey = normalizeProviderKey(base.baseUrl);
    const mappedKey = providerKeyMap[pKey];
    const sessKey = sessionStorage.getItem(STORAGE_SESSION_KEY);
    if (mappedKey) base.apiKey = mappedKey;
    else if (sessKey) base.apiKey = sessKey;
    if (pKey && base.apiKey) {
      providerKeyMap[pKey] = base.apiKey;
      persistProviderKeyMap();
    }
    lastProviderKey = pKey;
  } catch {
    // ignore
  }
  return base;
}

let myLlm = loadMyLlm();
let myPersona = loadMyPersona();
let myNickname = loadMyNickname();
let mySpectator = false;
let lobbyEnabledRoles = createDefaultEnabledRoles(true);
let lastRoleControlsKey = '';
let lastSummary = null;

const SPECIAL_ROLE_UI = [
  { id: 'sheriff', label: '警长', faction: 'goose' },
  { id: 'detective', label: '侦探', faction: 'goose' },
  { id: 'canadian', label: '加拿大', faction: 'goose' },
  { id: 'celebrity', label: '网红', faction: 'goose' },
  { id: 'birdwatcher', label: '观鸟者', faction: 'goose' },
  { id: 'morphling', label: '变形鸭', faction: 'duck' },
  { id: 'demolitionist', label: '炸弹王', faction: 'duck' },
  { id: 'professional', label: '专业杀手', faction: 'duck' },
  { id: 'pelican', label: '鹈鹕', faction: 'neutral' },
  { id: 'dodo', label: '呆呆鸟', faction: 'neutral' }
];
let celebrityBannerUntil = 0;

function loadMyNickname() {
  try {
    return String(localStorage.getItem(STORAGE_NICKNAME) || '').trim().slice(0, 12);
  } catch {
    return '';
  }
}

function loadMyPersona() {
  try {
    const saved = localStorage.getItem(STORAGE_PERSONA);
    if (saved && saved.trim()) return saved.trim().slice(0, 64);
  } catch {
    // ignore
  }
  return PERSONA_PRESETS[0].style;
}

function saveMyLlm() {
  try {
    const pKey = normalizeProviderKey(myLlm.baseUrl);
    if (pKey) {
      if (String(myLlm.apiKey || '').trim()) providerKeyMap[pKey] = String(myLlm.apiKey).trim();
      else delete providerKeyMap[pKey];
    }
    persistProviderKeyMap();
    const safePrefs = {
      enabled: Boolean(myLlm.enabled),
      baseUrl: myLlm.baseUrl,
      model: myLlm.model,
      thinkingEffort: myLlm.thinkingEffort || 'none'
    };
    if (rememberApiKey) {
      localStorage.setItem(STORAGE_REMEMBER_KEY, '1');
      localStorage.setItem(STORAGE_LLM, JSON.stringify({ ...safePrefs, apiKey: myLlm.apiKey || '' }));
    } else {
      localStorage.removeItem(STORAGE_REMEMBER_KEY);
      localStorage.setItem(STORAGE_LLM, JSON.stringify(safePrefs));
    }
    if (myLlm.apiKey) sessionStorage.setItem(STORAGE_SESSION_KEY, myLlm.apiKey);
    else sessionStorage.removeItem(STORAGE_SESSION_KEY);
    localStorage.setItem(STORAGE_PERSONA, myPersona);
    localStorage.setItem(STORAGE_NICKNAME, myNickname);
  } catch {
    // ignore
  }
}

const defaultThinkingOptionsHtml = els.myThinkingEffort ? els.myThinkingEffort.innerHTML : '';

function syncLlmPresetActive() {
  if (!els.myLlmDrawer) return;
  const activeKey = normalizeProviderKey(myLlm.baseUrl);
  for (const btn of els.myLlmDrawer.querySelectorAll('.preset-btn')) {
    btn.classList.toggle('active', Boolean(activeKey) && normalizeProviderKey(btn.dataset.url) === activeKey);
  }
}

function restoreThinkingOptionsIfNeeded(targetValue) {
  if (!els.myThinkingEffort || !defaultThinkingOptionsHtml) return;
  const hasOption = [...els.myThinkingEffort.options].some((o) => o.value === targetValue);
  if (!hasOption) {
    els.myThinkingEffort.innerHTML = defaultThinkingOptionsHtml;
  }
}

function switchProviderBaseUrl(nextBaseUrl, { nextModel, nextThinking, syncNow = false } = {}) {
  const prevKey = lastProviderKey || normalizeProviderKey(myLlm.baseUrl);
  if (prevKey && String(myLlm.apiKey || '').trim()) {
    providerKeyMap[prevKey] = String(myLlm.apiKey).trim();
  }
  const nextUrlStr = String(nextBaseUrl || '');
  const nextKey = normalizeProviderKey(nextUrlStr);
  const providerChanged = Boolean(prevKey && nextKey !== prevKey);
  myLlm.baseUrl = nextUrlStr;
  if (nextModel !== undefined) {
    myLlm.model = nextModel;
    if (els.myModel) els.myModel.value = nextModel;
  }
  if (providerChanged && els.myThinkingEffort && defaultThinkingOptionsHtml) {
    els.myThinkingEffort.innerHTML = defaultThinkingOptionsHtml;
  }
  if (nextThinking) {
    restoreThinkingOptionsIfNeeded(nextThinking);
    myLlm.thinkingEffort = nextThinking;
    if (els.myThinkingEffort) els.myThinkingEffort.value = nextThinking;
  } else if (providerChanged && els.myThinkingEffort) {
    els.myThinkingEffort.value = myLlm.thinkingEffort || 'none';
  }
  if (providerChanged) {
    // Security: NEVER carry an old provider's API Key onto a different Base URL!
    const restored = (nextKey && providerKeyMap[nextKey]) || '';
    myLlm.apiKey = restored;
    if (els.myApiKey) els.myApiKey.value = restored;
    els.myModelSelect?.classList.add('hidden');
    lastProviderKey = nextKey;
    if (!restored && els.llmTestStatus) {
      els.llmTestStatus.textContent = '已切换模型服务商并清空旧 Key，请填入新服务商的 API Key';
      els.llmTestStatus.style.color = '#e8c98c';
    }
  } else if (nextKey) {
    lastProviderKey = nextKey;
  }
  if (els.myBaseUrl && els.myBaseUrl.value !== nextUrlStr) {
    els.myBaseUrl.value = nextUrlStr;
  }
  syncLlmPresetActive();
  if (syncNow) syncHuman(providerChanged);
  else scheduleHumanSync(500);
}

let syncHumanTimer = null;
let humanDirty = false;

function scheduleHumanSync(delayMs = 450) {
  humanDirty = true;
  saveMyLlm();
  clearTimeout(syncHumanTimer);
  syncHumanTimer = setTimeout(() => {
    syncHumanTimer = null;
    syncHuman();
  }, delayMs);
}

function flushHumanSync(forceSendKey = false) {
  if (!forceSendKey && !syncHumanTimer && !humanDirty) return;
  if (syncHumanTimer) {
    clearTimeout(syncHumanTimer);
    syncHumanTimer = null;
  }
  syncHuman(forceSendKey);
}

function syncHuman(forceSendKey = false) {
  if (syncHumanTimer) {
    clearTimeout(syncHumanTimer);
    syncHumanTimer = null;
  }
  saveMyLlm();
  const skinName = getSkinByColor(myColor).name.split('·')[0] || 'AI娘';
  const keySig = `${Boolean(myLlm.enabled)}|${myLlm.baseUrl}|${myLlm.apiKey}`;
  const includeKey = forceSendKey || keySig !== lastSyncedKeySig;
  const llmPayload = {
    enabled: Boolean(myLlm.enabled),
    baseUrl: myLlm.baseUrl,
    model: myLlm.model,
    thinkingEffort: myLlm.thinkingEffort || 'none'
  };
  if (includeKey) {
    llmPayload.apiKey = myLlm.apiKey;
  }
  if (ws && ws.readyState === 1) {
    lastSyncedKeySig = keySig;
    humanDirty = false;
    send({
      type: 'update_human',
      config: {
        name: myNickname.trim() || skinName,
        color: myColor,
        hat: 'none',
        persona: myPersona,
        spectator: Boolean(mySpectator),
        llmConfig: llmPayload
      }
    });
  }
}

async function copyTextToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback for plain HTTP origins where navigator.clipboard is restricted
    }
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.top = '-9999px';
    ta.style.left = '-9999px';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

function syncLobbyRules() {
  if (!latestState?.isHost) return;
  const anySpecial = SPECIAL_ROLE_IDS.some((id) => Boolean(lobbyEnabledRoles[id]));
  send({
    type: 'update_lobby',
    settings: {
      totalPlayers: Number(els.totalPlayers.value || 6),
      duckCount: Number(els.duckCount.value || 1),
      enableSpecialRoles: anySpecial,
      enabledRoles: { ...lobbyEnabledRoles },
      isPublic: els.toggleRoomPublic ? els.toggleRoomPublic.checked : true,
      shareHostLlmForBots: els.toggleShareHostLlm.checked
    }
  });
}

function getActiveLobbyPresetId() {
  const total = Number(els.totalPlayers.value || 6);
  const ducks = Number(els.duckCount.value || 1);
  const hit = LOBBY_PRESETS.find(
    (p) =>
      p.totalPlayers === total &&
      p.duckCount === ducks &&
      SPECIAL_ROLE_IDS.every((id) => Boolean(lobbyEnabledRoles[id]) === Boolean(p.enabledRoles[id]))
  );
  return hit ? hit.id : '';
}

function renderLobbyRoleControls(isHost) {
  const activePreset = getActiveLobbyPresetId();
  const key = `${isHost}|${activePreset}|${SPECIAL_ROLE_IDS.map((id) => (lobbyEnabledRoles[id] ? '1' : '0')).join('')}`;
  if (key === lastRoleControlsKey) return;
  lastRoleControlsKey = key;

  if (els.lobbyPresets) {
    els.lobbyPresets.innerHTML = LOBBY_PRESETS.map(
      (p) =>
        `<button type="button" class="preset-btn ${activePreset === p.id ? 'active' : ''}" data-preset-id="${p.id}" ${
          isHost ? '' : 'disabled'
        }>${plainLabel(p.label)}</button>`
    ).join('');
  }
  if (els.rolePoolChips) {
    els.rolePoolChips.innerHTML = SPECIAL_ROLE_UI.map((r) => {
      const on = Boolean(lobbyEnabledRoles[r.id]);
      return `<button type="button" class="role-chip ${r.faction} ${on ? 'on' : ''}" data-role-id="${r.id}" aria-pressed="${on}" ${
        isHost ? '' : 'disabled'
      }>${on ? '✓ ' : ''}${r.label}</button>`;
    }).join('');
  }
}

// 5–6 player games are 1-duck only on the server; grey the option instead of silently rewriting it.
// Returns true when the selection had to be corrected.
function syncDuckOption() {
  const allow = Number(els.totalPlayers.value || 6) >= 7;
  const opt2 = els.duckCount.querySelector('option[value="2"]');
  if (opt2) opt2.disabled = !allow;
  els.duckHint?.classList.toggle('hidden', allow);
  if (!allow && els.duckCount.value === '2') {
    els.duckCount.value = '1';
    return true;
  }
  return false;
}

function esc(s) {
  return String(s || '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

// Shared preset labels carry a leading emoji for in-game logs; the lobby UI shows plain text.
function plainLabel(label) {
  return String(label || '').replace(/^[^\p{L}\p{N}\[【]+/u, '');
}

// Decorative 8-girl lineup on the portal; reuses the small sprites the canvas already preloads.
function renderPortalCast() {
  const box = document.getElementById('portal-cast');
  if (!box) return;
  box.innerHTML = PLAYER_COLORS.map(
    (c) =>
      `<figure class="cast-card" style="--skin:${c.hex}"><img src="${getCharacterUrl(c.hex)}" alt="" /><figcaption>${esc(c.name)}</figcaption></figure>`
  ).join('');
}

function renderColorPicker() {
  const skin = getSkinByColor(myColor);
  const nextSrc = getBigPortraitUrl(myColor);
  if (els.avatarPreviewImg && !els.avatarPreviewImg.src.endsWith(nextSrc)) {
    els.avatarPreviewImg.src = nextSrc;
    // Restart the fade-in only on a real switch, so lobby re-renders don't flicker the portrait.
    els.avatarPreviewImg.classList.remove('is-swapping');
    void els.avatarPreviewImg.offsetWidth;
    els.avatarPreviewImg.classList.add('is-swapping');
  }
  if (els.avatarPreviewName) els.avatarPreviewName.textContent = skin.name;
  if (els.avatarPreviewTag) els.avatarPreviewTag.textContent = skin.tag || '';
  // Tints the hero stage spotlight with the selected AI girl's signature color.
  els.avatarPreviewImg?.closest('.avatar-pedestal')?.style.setProperty('--skin', skin.hex);

  els.colorPicker.innerHTML = PLAYER_COLORS.map(
    (c) =>
      `<button type="button" class="avatar-choice ${c.hex === myColor ? 'active' : ''}" data-color="${c.hex}" title="${c.name}"><img src="${getCharacterUrl(c.hex)}" alt="${c.name}" /></button>`
  ).join('');
  for (const btn of els.colorPicker.querySelectorAll('.avatar-choice')) {
    btn.addEventListener('click', () => {
      myColor = btn.dataset.color;
      renderColorPicker();
      syncHuman();
    });
  }
}

function renderPersonaPresets() {
  els.personaPresets.innerHTML = PERSONA_PRESETS.map(
    (p) =>
      `<button type="button" class="preset-btn ${myPersona === p.style ? 'active' : ''}" data-style="${esc(p.style)}">${plainLabel(p.label)}</button>`
  ).join('');
  for (const btn of els.personaPresets.querySelectorAll('.preset-btn')) {
    btn.addEventListener('click', () => {
      myPersona = btn.dataset.style;
      els.playerPersona.value = myPersona;
      renderPersonaPresets();
      syncHuman();
    });
  }
}

function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 6);
}

function setUrlRoomCode(code) {
  try {
    const nextUrl = code ? `${window.location.pathname}?room=${encodeURIComponent(code)}` : window.location.pathname;
    window.history.replaceState(null, '', nextUrl);
  } catch {
    // ignore history errors in sandboxed iframes
  }
}

function showPortalError(msg) {
  if (!els.portalError) return;
  if (!msg) {
    els.portalError.textContent = '';
    els.portalError.classList.add('hidden');
  } else {
    els.portalError.textContent = msg;
    els.portalError.classList.remove('hidden');
  }
}

async function loadPublicRooms() {
  if (!els.portalRoomList) return;
  try {
    const res = await fetch('/api/rooms', { cache: 'no-store' });
    const data = await res.json();
    const rooms = Array.isArray(data?.rooms) ? data.rooms : [];
    if (!rooms.length) {
      els.portalRoomList.innerHTML =
        '<div class="portal-empty">暂时没有公开房间<small>创建一个房间，再把邀请链接发给朋友</small></div>';
      return;
    }
    els.portalRoomList.innerHTML = rooms
      .map((r) => {
        const statusTxt = r.phase === 'lobby' ? '等待开局' : '对局中';
        return `<div class="room-row-card">
          <div class="room-row-meta">
            <div class="room-row-title">
              <span class="room-code-tag">${esc(r.code)}</span>
              <strong>${esc(r.hostName)} 的房间</strong>
            </div>
            <div class="room-row-sub">${statusTxt} · 真人 ${r.humansCount}/${r.totalPlayers} · ${r.duckCount}只坏鸭${r.enableSpecialRoles ? ' · 已启用特殊职业' : ''}</div>
          </div>
          <button type="button" class="btn-pill-sm" data-join-code="${esc(r.code)}">加入</button>
        </div>`;
      })
      .join('');
  } catch {
    els.portalRoomList.innerHTML = '<div class="portal-empty">无法读取房间列表，请点刷新重试。</div>';
  }
}

function showPortal(errorMsg = '') {
  els.portal?.classList.remove('hidden');
  els.lobby.classList.add('hidden');
  els.roamHud.classList.add('hidden');
  els.alertScreen.classList.add('hidden');
  els.meetingScreen.classList.add('hidden');
  els.ejectScreen.classList.add('hidden');
  els.summaryScreen.classList.add('hidden');
  showPortalError(errorMsg);
  loadPublicRooms();
  if (!portalRefreshTimer) {
    portalRefreshTimer = setInterval(() => {
      if (els.portal && !els.portal.classList.contains('hidden')) loadPublicRooms();
    }, 5000);
  }
}

function leaveRoom(errorMsg = '') {
  manualLeave = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try {
      ws.close(1000, 'leave_room');
    } catch {
      // ignore
    }
    ws = null;
  }
  activeRoomCode = '';
  hydratedRoomCode = '';
  latestState = null;
  lastHumansOnlineKey = '';
  lastLobbyChatKey = '';
  lastRoleControlsKey = '';
  setUrlRoomCode('');
  showPortal(errorMsg);
}

function connect(roomCode) {
  const code = normalizeRoomCode(roomCode || activeRoomCode);
  if (!code) {
    showPortal();
    return;
  }
  activeRoomCode = code;
  manualLeave = false;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (ws) {
    try {
      ws.onclose = null;
      ws.close(1000, 'switch_room');
    } catch {
      // ignore
    }
    ws = null;
  }
  els.portal?.classList.add('hidden');
  if (!latestState || latestState.phase === 'lobby') {
    els.lobby.classList.remove('hidden');
    els.roamHud.classList.add('hidden');
    els.alertScreen.classList.add('hidden');
    els.meetingScreen.classList.add('hidden');
    els.ejectScreen.classList.add('hidden');
    els.summaryScreen.classList.add('hidden');
  }
  if (els.lobbyRoomCode) els.lobbyRoomCode.textContent = code;
  setUrlRoomCode(code);

  const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
  const sid = encodeURIComponent(getSessionId());
  const tok = getAuthToken();
  const tokQuery = tok ? `&token=${encodeURIComponent(tok)}` : '';
  const socket = new WebSocket(`${proto}//${location.host}/ws?sid=${sid}${tokQuery}&room=${encodeURIComponent(code)}`);
  ws = socket;
  socket.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.type === 'room_error') {
      if (msg.code === 'auth_failed') {
        rotateSessionIdentity();
      }
      leaveRoom(msg.error || '无法加入该房间，请核对房间码。');
      return;
    }
    if (msg.type === 'welcome') {
      clientId = msg.clientId;
      if (msg.authToken) saveAuthToken(msg.authToken);
      lastSyncedKeySig = '';
      if (msg.roomCode) {
        activeRoomCode = msg.roomCode;
        setUrlRoomCode(msg.roomCode);
        if (els.lobbyRoomCode) els.lobbyRoomCode.textContent = msg.roomCode;
      }
      if (msg.human) {
        myColor = msg.human.color || myColor;
        mySpectator = Boolean(msg.human.spectator);
        if (els.toggleSpectator) els.toggleSpectator.checked = mySpectator;
        renderColorPicker();
      }
      syncHuman(true);
    } else if (msg.type === 'event') {
      handleEvent(msg.event);
    } else if (msg.type === 'state') {
      latestState = msg.state;
      renderer.pushSnapshot(latestState, performance.now());
      updateUI(latestState);
    }
  };
  socket.onclose = () => {
    if (ws !== socket || manualLeave || !activeRoomCode) return;
    if (latestState && latestState.phase !== 'lobby') {
      showToast('⚠️ 与服务器断开连接，正在自动重连…', 2500);
    }
    reconnectTimer = setTimeout(() => connect(activeRoomCode), 1500);
  };
}

function isEventAudible(ev, maxDist) {
  if (!latestState || latestState.omniscient) return true;
  if (typeof ev.x !== 'number' || typeof ev.y !== 'number') return true;
  const selfEntity = latestState.players?.find((p) => p.id === clientId && p.visible);
  if (!selfEntity) return false;
  return Math.hypot(selfEntity.x - ev.x, selfEntity.y - ev.y) <= maxDist;
}

function handleEvent(ev) {
  if (ev.type === 'meeting_alert') {
    audio.stopSpeech();
    audio.playAlarm();
    lastTranscriptKey = '';
    renderedTranscriptIds.clear();
    lastSuspectGridKey = '';
    lastEjectKey = '';
    spokenIds.clear();
    whisperOpen = false;
    els.whisperPopover?.classList.add('hidden');
    if (els.meetWhisperInput) els.meetWhisperInput.value = '';
    els.transcriptList.innerHTML = '';
    els.liveSpeechBox.classList.add('hidden');
    els.alertIcon.innerHTML = uiIcon(ev.reason === 'body' ? 'bolt' : 'bell', 'ui-ico-lg');
    const reporter = ev.reporterName || '有人';
    els.alertTitle.textContent =
      ev.reason === 'body'
        ? `${reporter} 发现了 ${ev.victimName || '一名选手'} 断电倒地！`
        : `${reporter} 拉响了庄园紧急铜铃！`;
    els.alertSub.textContent = `事发地点：${ev.location || '庄园某处'} — 全员返回红毯圆桌对质！`;
  } else if (ev.type === 'kill' || ev.type === 'sheriff_misfire') {
    // Proximity-only kill SFX! Distant players across the manor hear NOTHING!
    if (isEventAudible(ev, KILL_SOUND_RANGE)) {
      audio.playKillSlash();
      if (typeof ev.x === 'number') renderer.triggerKillFX(ev.x, ev.y, ev.color);
    }
  } else if (ev.type === 'morph_fx') {
    // Server only sends this to viewers who could see it; ids may be aliases, so don't re-check them.
    audio.playMorphPoof();
    if (typeof ev.x === 'number') renderer.triggerMorphFX(ev.x, ev.y);
  } else if (ev.type === 'inspect_fx') {
    if (!ev.detectiveId || ev.detectiveId === clientId || latestState?.omniscient) {
      audio.playInspectScan(Boolean(ev.hasBlood));
      if (typeof ev.x === 'number') renderer.triggerInspectFX(ev.x, ev.y, Boolean(ev.hasBlood));
    }
  } else if (ev.type === 'bomb_planted') {
    if (!ev.planterId || ev.planterId === clientId || latestState?.omniscient) {
      audio.playBombPlant();
    }
  } else if (ev.type === 'bomb_armed') {
    if (!ev.targetId || ev.targetId === clientId || latestState?.omniscient) {
      audio.playBombPlant();
    }
  } else if (ev.type === 'bomb_passed') {
    // Official hidden bomb rule: only the passer, the new recipient, or spectators hear bomb pass!
    if (ev.fromId === clientId || ev.toId === clientId || latestState?.omniscient) {
      audio.playBombPlant();
    }
  } else if (ev.type === 'bomb_exploded') {
    if (isEventAudible(ev, KILL_SOUND_RANGE + 180)) {
      audio.playExplosion();
      if (typeof ev.x === 'number') renderer.triggerBombExplodeFX(ev.x, ev.y);
    }
  } else if (ev.type === 'pelican_swallow') {
    audio.playSwallowGulp();
    if (typeof ev.x === 'number') renderer.triggerSwallowFX(ev.x, ev.y);
  } else if (ev.type === 'pelican_release') {
    if (isEventAudible(ev, 650)) {
      audio.playPelicanRelease();
      if (typeof ev.x === 'number') renderer.triggerReleaseFX(ev.x, ev.y);
    }
  } else if (ev.type === 'door_locked') {
    if (isEventAudible(ev, 650)) {
      audio.playDoorSlam();
      renderer.triggerDoorSlamFX();
    }
  } else if (ev.type === 'vent') {
    // Server-filtered to actor + witnesses (contract item 3)
    audio.playVent();
  } else if (ev.type === 'lights_out') {
    audio.playLightsOut();
  } else if (ev.type === 'fire_crisis_started') {
    audio.playLightsOut();
  } else if (ev.type === 'fire_valve_closed' || ev.type === 'fire_crisis_fixed') {
    audio.playTaskDone();
  } else if (ev.type === 'celebrity_died') {
    celebrityBannerUntil = Date.now() + 9000;
    if (els.celebrityBanner) {
      els.celebrityBanner.textContent = `🌟 网红 ${ev.victimName || ''} ${ev.timeStr || ''} 遇害 · 记住身旁同场人`;
      els.celebrityBanner.classList.remove('hidden');
    }
    audio.playUiClick();
  } else if (ev.type === 'task_done' && ev.playerId === clientId) {
    audio.playTaskDone();
  } else if (ev.type === 'coach_whisper_sent' && ev.playerId === clientId) {
    audio.playUiClick();
  } else if (ev.type === 'meeting_speech') {
    audio.playSpeechPop();
  } else if (ev.type === 'vote_cast') {
    audio.playVoteStamp();
  } else if (ev.type === 'roam_resumed' || ev.type === 'match_ended') {
    audio.stopSpeech();
    whisperOpen = false;
    els.whisperPopover?.classList.add('hidden');
    if (els.roamWhisperInput) els.roamWhisperInput.value = '';
    if (els.meetWhisperInput) els.meetWhisperInput.value = '';
  }
}

function updateLobbyUI(state) {
  const isHost = Boolean(state.isHost);
  const meHuman = state.humans.find((h) => h.id === state.selfId);

  if (els.lobbyRoomCode && state.roomCode) {
    els.lobbyRoomCode.textContent = state.roomCode;
  }
  els.hostRoleBadge.textContent = isHost ? '房主' : '教练 · 等待房主开局';
  els.hostRoleBadge.classList.toggle('is-host', isHost);

  els.totalPlayers.disabled = !isHost;
  els.duckCount.disabled = !isHost;
  if (els.toggleRoomPublic) els.toggleRoomPublic.disabled = !isHost;
  els.toggleShareHostLlm.disabled = !isHost;
  const shouldSyncFromServer = !isHost || hydratedRoomCode !== (state.roomCode || 'default');
  if (shouldSyncFromServer) {
    hydratedRoomCode = state.roomCode || 'default';
    els.totalPlayers.value = String(state.totalPlayers);
    els.duckCount.value = String(state.duckCount);
    if (state.enabledRoles) {
      lobbyEnabledRoles = { ...createDefaultEnabledRoles(Boolean(state.enableSpecialRoles)), ...state.enabledRoles };
    } else {
      lobbyEnabledRoles = createDefaultEnabledRoles(Boolean(state.enableSpecialRoles));
    }
    if (els.toggleRoomPublic) els.toggleRoomPublic.checked = Boolean(state.isPublic);
    els.toggleShareHostLlm.checked = Boolean(state.shareHostLlmForBots);
  }
  if (syncDuckOption() && isHost) syncLobbyRules();
  renderLobbyRoleControls(isHost);

  if (meHuman) {
    mySpectator = Boolean(meHuman.spectator);
    if (els.toggleSpectator) els.toggleSpectator.checked = mySpectator;
  }

  const readyGuests = state.humans.filter((h) => !h.isHost && !h.spectator);
  const readyCount = readyGuests.filter((h) => h.ready).length;
  els.btnStart.classList.toggle('hidden', !isHost);
  els.btnReady.classList.toggle('hidden', isHost);
  if (isHost) {
    els.btnStart.textContent = readyGuests.length
      ? `开始对决（已就绪 ${readyCount}/${readyGuests.length}）`
      : mySpectator
        ? '开始纯 AI 观战局'
        : '开始对决';
  } else if (meHuman) {
    els.btnReady.disabled = Boolean(meHuman.spectator);
    els.btnReady.textContent = meHuman.spectator
      ? '观战席 · 开局后进入上帝视角'
      : meHuman.ready
        ? '已准备 · 等待房主开局'
        : '准备就绪';
    els.btnReady.classList.toggle('ready-on', Boolean(meHuman.ready && !meHuman.spectator));
  }

  const seatedCount = state.humans.filter((h) => !h.spectator).length;
  const specCount = state.humans.length - seatedCount;
  // Lobby chat is pointless while you're alone in the room; show it once a second human joins.
  document.querySelector('.lobby-chat-box')?.classList.toggle('hidden', state.humans.length < 2);
  const humansKey =
    `${isHost}|` +
    state.humans
      .map((h) => `${h.id}:${h.name}:${h.color}:${h.hat}:${h.isHost}:${h.ready}:${h.spectator}:${h.llmLabel}`)
      .join('|');
  if (humansKey !== lastHumansOnlineKey) {
    lastHumansOnlineKey = humansKey;
    els.humansOnline.innerHTML =
      `<div class="humans-head">${seatedCount} 位教练在线${specCount ? ` · ${specCount} 位观战` : ''} · 空位由 AI 自动补满</div>` +
      `<div class="human-chips">` +
      state.humans
        .map((h) => {
          const roleTag = h.isHost
            ? '<span class="chip-tag host">房主</span>'
            : h.spectator
              ? ''
              : h.ready
                ? '<span class="chip-tag ok">已就绪</span>'
                : '<span class="chip-tag wait">未准备</span>';
          const specTag = h.spectator ? '<span class="chip-tag spec">观战</span>' : '';
          const kickBtn =
            isHost && !h.isHost
              ? `<button type="button" class="chip-kick-btn" data-kick-id="${esc(h.id)}" title="将 ${esc(h.name)} 移出房间">✕</button>`
              : '';
          return `<span class="human-chip">
          ${avatarBustHtml(h.color, 'mini-avatar', readableColor(h.color))}
          <span class="chip-text"><strong>${esc(h.name)}</strong><small>大脑：${esc(h.llmLabel || '内置瞬算')}</small></span>
          ${roleTag}${specTag}${kickBtn}
        </span>`;
        })
        .join('') +
      `</div>`;
  }

  const chatKey = state.lobbyChat.map((c) => c.id).join(',');
  if (chatKey !== lastLobbyChatKey) {
    lastLobbyChatKey = chatKey;
    els.lobbyChatList.innerHTML = state.lobbyChat.length
      ? state.lobbyChat
          .map(
            (c) =>
              `<div class="chat-line"><strong style="color:${readableColor(c.color)}">${esc(c.name)}</strong>：${esc(c.text)}</div>`
          )
          .join('')
      : '<div class="chat-empty">进房的教练们可以在这里打招呼、晒自己的模型再开局</div>';
    els.lobbyChatList.scrollTop = els.lobbyChatList.scrollHeight;
  }
}

function updateUI(state) {
  els.lobby.classList.toggle('hidden', state.phase !== 'lobby');
  els.roamHud.classList.toggle('hidden', state.phase !== 'roam');
  els.alertScreen.classList.toggle('hidden', state.phase !== 'alert');
  els.meetingScreen.classList.toggle('hidden', state.phase !== 'discuss' && state.phase !== 'vote');
  els.ejectScreen.classList.toggle('hidden', state.phase !== 'eject');
  els.summaryScreen.classList.toggle('hidden', state.phase !== 'ended');
  const showElimChoice = Boolean(
    state.elimChoicePending && state.phase !== 'lobby' && state.phase !== 'ended' && state.phase !== 'alert'
  );
  els.elimChoiceModal?.classList.toggle('hidden', !showElimChoice);
  if (showElimChoice && whisperOpen) {
    whisperOpen = false;
    els.whisperPopover?.classList.add('hidden');
  }

  if (state.phase !== 'discuss' && state.phase !== 'vote') {
    syncCoachReplay(null, '');
  }
  if (state.phase === 'lobby' || state.phase === 'ended') {
    lastTaskPct = -1;
    lastHudRoomText = '';
    if (detailOpen) {
      detailOpen = false;
      els.hudDetailDrawer?.classList.add('hidden');
      els.btnHudDetail?.classList.remove('open');
    }
  }
  if (state.phase === 'lobby') {
    if (suspectNotes.size) suspectNotes.clear();
    if (els.roamWhisperInput) els.roamWhisperInput.value = '';
    if (els.meetWhisperInput) els.meetWhisperInput.value = '';
    whisperOpen = false;
    els.whisperPopover?.classList.add('hidden');
    updateLobbyUI(state);
    return;
  }
  if (state.phase === 'roam') {
    updateRoamHud(state);
    return;
  }
  if (state.phase === 'alert') {
    renderAlertReporter(state.meeting);
    return;
  }
  if ((state.phase === 'discuss' || state.phase === 'vote') && state.meeting) {
    updateMeetingUI(state);
    return;
  }
  if (state.phase === 'eject' && state.ejectResult) {
    renderEject(state.ejectResult);
    return;
  }
  if (state.phase === 'ended' && state.summary) {
    els.btnSumLobby.classList.toggle('hidden', !state.isHost);
    els.btnSumRematch.classList.toggle('hidden', !state.isHost);
    els.sumGuestWait.classList.toggle('hidden', Boolean(state.isHost));
    if (!state.summary.unchanged && state.summary.endedAt !== lastSummaryAt) {
      lastSummaryAt = state.summary.endedAt;
      suspectNotes.clear();
      const card = els.summaryScreen?.querySelector('.summary-card');
      if (card) card.scrollTop = 0;
      renderSummary(state.summary);
    }
  }
}

function renderAlertReporter(m) {
  const show = Boolean(m?.reporterColor);
  els.alertReporter.classList.toggle('hidden', !show);
  if (!show) {
    lastAlertKey = '';
    return;
  }
  const key = `${m.reporterId || ''}|${m.reporterColor}`;
  if (key === lastAlertKey) return;
  lastAlertKey = key;
  els.alertReporter.src = getBigPortraitUrl(m.reporterColor);
  els.alertReporter.style.borderColor = m.reporterColor;
}

function voterFaces(breakdown, targetId) {
  return breakdown
    .filter((b) => b.targetId === targetId)
    .map((b) => avatarBustHtml(b.voterColor, 'voter-face', readableColor(b.voterColor), b.voterName))
    .join('');
}

function renderEject(r) {
  const totals = r.voteTotals || [];
  const breakdown = r.voteBreakdown || [];
  const eKey = `${r.title}|${totals.map((v) => `${v.targetId}:${v.count}`).join(',')}`;
  if (eKey === lastEjectKey) return;
  lastEjectKey = eKey;
  const showDoor = Boolean(r.ejected && r.victimColor);
  // Re-adding the node restarts the "pushed out the door" CSS animation every ejection
  els.ejectDoor.classList.add('hidden');
  if (showDoor) {
    els.ejectPortrait.src = getBigPortraitUrl(r.victimColor);
    void els.ejectDoor.offsetWidth;
    els.ejectDoor.classList.remove('hidden');
  }
  els.ejectSeal.classList.toggle('hidden', showDoor && r.roleId !== 'dodo');
  els.ejectIcon.innerHTML = uiIcon(r.roleId === 'dodo' ? 'mask' : r.ejected ? 'door' : 'scale', 'ui-ico-lg');
  els.ejectTitle.textContent = r.title || '';
  els.ejectSub.textContent = r.subtitle || '';
  els.ejectVotes.innerHTML = totals
    .map((v, idx) => {
      const faces = voterFaces(breakdown, v.targetId);
      return `<div class="vote-chip" style="--vi:${idx}"><strong style="color:${readableColor(v.targetColor)}">${esc(v.targetName)}</strong><span class="vote-count">${v.count} 票</span>${
        faces ? `<span class="voter-faces">${faces}</span>` : ''
      }</div>`;
    })
    .join('');
}

function updateWhisperWidgets(me, phase = 'roam') {
  const canShow = Boolean(me && me.alive);
  const left = Math.max(0, me?.whispersLeft ?? 0);
  const per = me?.whispersPerRound ?? 1;
  const used = Boolean(me && left <= 0);
  const sent = me?.coachWhisper;
  const isMeet = phase === 'discuss' || phase === 'vote';

  // Roam whisper floating dock
  els.coachWhisperBar.classList.toggle('hidden', !canShow);
  if (canShow && !isMeet) {
    const roamIcon = uiIcon(used ? 'check' : 'earpiece', 'ui-ico-sm');
    const roamLabel = used ? '行动密令已下 · 开会再发 1 条' : `行动密令 (${left}/${per})`;
    const roamAck = sent?.scope === 'roam' ? `${sent.ack || '已执行'}（“${sent.text}”）` : '';
    const roamHtml = `${roamIcon}<span>${esc(roamLabel)}</span>`;
    if (els.btnWhisperToggle.dataset.lastLabel !== roamLabel) {
      els.btnWhisperToggle.dataset.lastLabel = roamLabel;
      els.btnWhisperToggle.innerHTML = roamHtml;
      els.whisperBadge.innerHTML = roamHtml;
    }
    els.btnWhisperToggle.classList.toggle('used', used);
    els.whisperBadge.classList.toggle('used', used);
    els.whisperAck.textContent = roamAck;
    els.roamWhisperForm.classList.toggle('hidden', used);
    els.roamWhisperQuick?.classList.toggle('hidden', used);
    els.whisperPopover.classList.toggle('hidden', !whisperOpen);
  }

  // Meeting whisper bar (independent 1/1 refresh every meeting!)
  els.meetWhisperWrap.classList.toggle('hidden', !canShow);
  if (canShow && isMeet) {
    const meetText = used
      ? '圆桌密令已传达 · 下轮刷新'
      : phase === 'vote'
        ? '讨论已结束 · 本轮密令已截止'
        : `圆桌密令 (${left}/${per}) · 定票前可传话`;
    const meetAck =
      sent?.scope === 'meeting'
        ? `${sent.ack || '已传达'}（“${sent.text}”）`
        : sent
          ? `跑图密令：“${sent.text}”`
          : '';
    if (els.meetWhisperBadge.dataset.lastLabel !== meetText) {
      els.meetWhisperBadge.dataset.lastLabel = meetText;
      els.meetWhisperBadge.innerHTML = `${uiIcon(used ? 'check' : 'earpiece', 'ui-ico-sm')}<span>${esc(meetText)}</span>`;
    }
    els.meetWhisperBadge.classList.toggle('used', used);
    els.meetWhisperAck.textContent = meetAck;
    const hideMeetInput = used || phase === 'vote';
    els.meetWhisperForm.classList.toggle('hidden', hideMeetInput);
    els.meetWhisperQuick?.classList.toggle('hidden', hideMeetInput);
  }
}

function cdOrb(ico, cdRaw, readyTxt, phrase) {
  const cd = Math.ceil(cdRaw || 0);
  return { ico, txt: cd > 0 ? `${cd}s` : readyTxt, cls: cd > 0 ? 'cooling' : 'ready', phrase };
}

function buildSkillOrbs(me) {
  const orbs = [];
  if (!me.alive || me.swallowedBy) return orbs;
  if (me.canKill) {
    const bomber = me.roleId === 'demolitionist';
    const ico = bomber ? 'bomb' : me.roleId === 'sheriff' ? 'star' : 'blade';
    orbs.push(cdOrb(ico, me.killCd, '就绪', bomber ? ORB_PHRASE.bomb : ORB_PHRASE.kill));
  }
  if (me.roleId === 'morphling') {
    const remembered = me.morphRememberedNames || [];
    if (me.morphedAs) {
      orbs.push({ ico: 'mask', txt: `${me.morphedLeftSec}s`, cls: 'active', phrase: ORB_PHRASE.morph });
    } else if (!remembered.length && !me.morphSampleName) {
      orbs.push({ ico: 'scan', txt: '记样貌', cls: 'cooling', phrase: ORB_PHRASE.morph, extraTip: '靠近好人待约2.5秒记住样貌（可记多人）' });
    } else {
      const label = remembered.length > 1 ? `记${remembered.length}人` : remembered[0] || me.morphSampleName;
      const listTxt = remembered.length ? remembered.join('、') : me.morphSampleName;
      orbs.push({
        ...cdOrb('mask', me.morphCd, label, ORB_PHRASE.morph),
        extraTip: `已记样貌：${listTxt}（可发密令指定「变形成某号」）`
      });
    }
  }
  if (me.roleId === 'detective') {
    orbs.push(
      me.inspectedThisRound
        ? { ico: 'search', txt: '已验', cls: 'cooling', phrase: ORB_PHRASE.inspect }
        : cdOrb('search', me.inspectCd, '查验', ORB_PHRASE.inspect)
    );
  }
  if (me.roleId === 'pelican') {
    orbs.push(cdOrb('swallow', me.eatCd, '吞噬', ORB_PHRASE.swallow));
    if (me.swallowedCount > 0) orbs.push({ ico: 'belly', txt: `${me.swallowedCount}人`, cls: 'active' });
  }
  if (isDuckRole(me.roleId)) {
    orbs.push(cdOrb('bolt', me.sabotageCd, '停电', ORB_PHRASE.lights));
    orbs.push(cdOrb('door', me.doorLockCd, '锁门', ORB_PHRASE.door));
  } else if (me.roleId !== 'pelican' && me.roleId !== 'dodo') {
    orbs.push({ ico: 'tasks', txt: '做任务', cls: 'cooling', phrase: ORB_PHRASE.tasks });
  }
  orbs.push({ ico: 'bell', txt: `×${me.meetingsLeft ?? 0}`, cls: 'cooling', phrase: ORB_PHRASE.bell });
  return orbs;
}

// Orbs are order shortcuts only while a whisper is available; otherwise they are display-only.
function renderSkillOrbs(me, phase) {
  const canOrder = Boolean(me.alive && !me.swallowedBy && (me.whispersLeft ?? 0) > 0 && phase === 'roam');
  const orbs = buildSkillOrbs(me);
  const key = `${canOrder}|${orbs.map((o) => `${o.ico}:${o.txt}:${o.cls}`).join('|')}`;
  if (key === lastSkillPillsKey) return;
  lastSkillPillsKey = key;
  els.hudSkillPills.innerHTML = orbs
    .map((o) => {
      const click = canOrder && o.phrase;
      const baseTip = click ? `点击填入密令：「${o.phrase}」` : o.phrase ? '本轮密令已用完，技能由 AI 自主释放' : '';
      const tip = o.extraTip ? (baseTip ? `${o.extraTip} · ${baseTip}` : o.extraTip) : baseTip;
      const attrs = click ? `role="button" tabindex="0" data-phrase="${esc(o.phrase)}"` : '';
      const badge = click ? `<span class="orb-order-badge">${uiIcon('earpiece', 'ui-ico-xs')}</span>` : '';
      return `<div class="skill-orb ${o.cls} ${click ? 'clickable' : 'locked'}" ${attrs} title="${esc(tip)}">${badge}<span class="orb-ico">${uiIcon(o.ico)}</span><span class="orb-txt">${esc(o.txt)}</span></div>`;
    })
    .join('');
}

function prefillWhisper(phrase) {
  audio.ensure();
  audio.playUiClick();
  els.roamWhisperInput.value = phrase;
  whisperOpen = true;
  els.whisperPopover?.classList.remove('hidden');
  els.roamWhisperInput.focus();
}

function maybeShowCoachHint(me) {
  if (coachHintChecked || !me?.alive) return;
  coachHintChecked = true;
  try {
    if (localStorage.getItem(STORAGE_COACH_HINT)) return;
  } catch {
    // storage blocked: still show the hint once per page load
  }
  els.coachHint?.classList.remove('hidden');
}

let lastTaskPct = -1;
let lastHudRoomText = '';

function updateRoamHud(state) {
  const pct = Math.round(state.taskRatio * 100);
  els.hudTaskPct.textContent = `${pct}%`;
  els.hudTaskFill.style.width = `${pct}%`;
  if (lastTaskPct >= 0 && pct > lastTaskPct) {
    els.hudTaskFill.classList.remove('is-gaining');
    void els.hudTaskFill.offsetWidth;
    els.hudTaskFill.classList.add('is-gaining');
  }
  lastTaskPct = pct;
  els.lightsBanner.classList.toggle('hidden', !state.lightsOut);
  if (els.crisisBanner) {
    const fc = state.fireCrisis;
    els.crisisBanner.classList.toggle('hidden', !fc);
    if (fc) {
      const openNames = (fc.valves || []).filter((v) => !v.fixed).map((v) => v.roomName.slice(-2));
      els.crisisBanner.textContent = `🔥 失火危机 ${fc.leftSec}s · 待关阀：${openNames.join(' / ') || '已完成'}`;
    }
  }
  if (els.celebrityBanner && celebrityBannerUntil > 0 && Date.now() > celebrityBannerUntil) {
    celebrityBannerUntil = 0;
    els.celebrityBanner.classList.add('hidden');
  }
  const firstRoamChip = els.roamWhisperQuick?.querySelector('.quick-chip');
  if (firstRoamChip) {
    if (state.fireCrisis) {
      firstRoamChip.dataset.whisper = '去关闭消防阀救火';
      firstRoamChip.textContent = '🔥 救火关阀';
    } else if (firstRoamChip.dataset.whisper === '去关闭消防阀救火') {
      firstRoamChip.dataset.whisper = '去配电房修灯恢复供电';
      firstRoamChip.innerHTML = '<span class="ico-slot" data-ico="bolt"></span>修灯';
      if (typeof hydrateIcons === 'function') hydrateIcons(firstRoamChip);
    }
  }
  if (els.duelBanner) els.duelBanner.classList.toggle('hidden', !state.finalDuel);
  els.btnLobby.classList.toggle('hidden', !state.isHost);

  const me = state.me;
  const selfEntity = state.players.find((p) => p.id === state.selfId);
  const viewerMode = state.viewerMode || (state.omniscient ? 'spectator' : 'coach');
  if (els.btnHudDetail) els.btnHudDetail.classList.toggle('hidden', !me);
  if (!me && detailOpen) {
    detailOpen = false;
    els.hudDetailDrawer?.classList.add('hidden');
    els.btnHudDetail?.classList.remove('open');
  }
  els.godHint.classList.add('hidden');
  els.spectatorBar?.classList.toggle('hidden', viewerMode !== 'spectator');
  if (viewerMode !== 'spectator') {
    els.specSplitPrompt?.classList.add('hidden');
  } else {
    renderSpectatorSeatPills(state);
  }
  els.guessWaitingBanner?.classList.toggle('hidden', !(viewerMode === 'guess' && !state.elimChoicePending));
  const minimapFrame = els.minimapCanvas?.parentElement;
  if (minimapFrame) minimapFrame.classList.toggle('hidden', viewerMode === 'guess');
  updateWhisperWidgets(me);

  const chats = state.roamChats || [];
  els.roamChatFeed.classList.toggle('hidden', chats.length === 0);
  const rcKey = chats.map((c) => c.id).join(',');
  if (rcKey !== lastRoamChatKey) {
    lastRoamChatKey = rcKey;
    els.roamChatFeed.innerHTML = chats
      .map(
        (c) =>
          `<div class="roam-chat-item ${c.replyToId ? 'is-reply' : ''} ${c.secretDuck ? 'is-secret-duck' : ''}" style="border-left-color:${
            c.secretDuck ? '#f87171' : readableColor(c.color)
          }">${
            ROAM_INTENT_TAG[c.intent] ? `<span class="roam-intent-tag">${ROAM_INTENT_TAG[c.intent]}</span>` : ''
          }<strong style="color:${readableColor(c.color)}">${esc(
            c.speakerName
          )}</strong>${
            c.targetName ? `<span class="roam-chat-arrow"> → ${esc(c.targetName)}</span>` : ''
          }<span class="roam-chat-room">[${esc(c.roomName)}]</span>：${esc(c.text)}</div>`
      )
      .join('');
  }

  if (me) {
    if (els.hudAvatarImg && selfEntity) {
      if (els.hudAvatarImg.dataset.color !== selfEntity.color) {
        els.hudAvatarImg.dataset.color = selfEntity.color;
        els.hudAvatarImg.src = getCharacterUrl(selfEntity.color);
      }
      if (els.hudAvatarFrame) els.hudAvatarFrame.style.borderColor = me.roleColor;
    }
    els.hudRoleName.textContent = me.alive
      ? `${me.name} · ${me.roleName}`
      : `${me.name} · ${me.roleName}（已淘汰）`;
    els.hudRoleName.style.color = me.roleColor;
    const nextRoomText = selfEntity?.roomName || '宴会厅';
    if (nextRoomText !== lastHudRoomText) {
      els.hudRoomName.textContent = nextRoomText;
      if (lastHudRoomText && me.alive) {
        els.hudRoomName.classList.remove('is-room-pop');
        void els.hudRoomName.offsetWidth;
        els.hudRoomName.classList.add('is-room-pop');
      }
      lastHudRoomText = nextRoomText;
    }
    els.hudRoomName.classList.toggle('hidden', !me.alive);
    els.bombBanner.classList.toggle('hidden', !(me.alive && me.bombLeftSec > 0));
    if (me.alive && me.bombLeftSec > 0) {
      els.bombBanner.innerHTML = `${uiIcon('bomb', 'ui-ico-sm')}<span>身上绑着定时炸弹（${me.bombLeftSec}s）！AI 正狂奔传弹！</span>`;
    }
    els.bellyBanner.classList.toggle('hidden', !(me.alive && me.swallowedBy));
    if (me.alive && me.swallowedBy) {
      els.bellyBanner.innerHTML = `${uiIcon('swallow', 'ui-ico-sm')}<span>被鹈鹕（${esc(me.swallowedByName || '')}）吞进肚中！杀掉它就能复活！</span>`;
      if (whisperOpen) {
        whisperOpen = false;
        els.whisperPopover?.classList.add('hidden');
      }
    }

    // Mobile-style circular skill orbs (bottom-right) — clickable order shortcuts
    renderSkillOrbs(me, state.phase);
    maybeShowCoachHint(me);

    els.hudAiStatus.textContent = me.alive
      ? me.swallowedBy
        ? `困在鹈鹕（${me.swallowedByName || ''}）肚中，等待救援…`
        : plainLabel(me.statusText) || 'AI 正在自主探索庄园…'
      : viewerMode === 'guess'
        ? '已淘汰 · 悬念观猜中（可随时揭晓身份转观战）'
        : '已揭晓全场身份 · 自由观战中';
    els.hudAiThought.textContent = me.thought ? plainLabel(me.thought) : '正在观察周围动静…';
    els.hudAiPlaybook.textContent = me.playbookHint ? plainLabel(me.playbookHint) : '';

    const myTasksKey = me.tasks.map((t) => `${t.id}:${t.done ? 1 : 0}`).join(',');
    if (myTasksKey !== lastMyTasksKey) {
      lastMyTasksKey = myTasksKey;
      els.hudMyTasks.innerHTML = me.tasks
        .map(
          (t) =>
            `<div class="task-row ${t.done ? 'done' : ''}"><span class="task-dot"></span><span>${esc(t.roomName)} · ${esc(t.label)}</span></div>`
        )
        .join('');
    }
  } else {
    els.bombBanner.classList.add('hidden');
    els.bellyBanner.classList.add('hidden');
    els.hudSkillPills.innerHTML = '';
    lastSkillPillsKey = '';
    els.hudRoleName.textContent = '上帝观战视角';
    els.hudRoleName.style.color = '#e8c98c';
    els.hudRoomName.textContent = '全庄园无迷雾';
    els.hudAiStatus.textContent = '全员身份透明可见，自由围观各位教练的 AI 互飙演技';
    els.hudAiThought.textContent = '';
    els.hudMyTasks.innerHTML = '';
  }
}

let coachReplayFrames = [];
let coachReplayIdx = 0;
let coachReplayTimer = null;
let coachReplayOpen = false;
let lastCoachReplayKey = '';

function stopCoachReplayPlay() {
  if (coachReplayTimer) {
    clearInterval(coachReplayTimer);
    coachReplayTimer = null;
  }
  if (els.btnReplayPlay) els.btnReplayPlay.textContent = '播放';
}

function renderCoachReplayFrame() {
  const frame = coachReplayFrames[coachReplayIdx];
  if (!frame || !els.coachReplayCanvas) return;
  const ctx = els.coachReplayCanvas.getContext('2d');
  const cw = els.coachReplayCanvas.width;
  const ch = els.coachReplayCanvas.height;
  const sx = cw / WORLD_W;
  const sy = ch / WORLD_H;

  ctx.clearRect(0, 0, cw, ch);
  ctx.fillStyle = frame.lightsOut ? '#07060d' : '#110d18';
  ctx.fillRect(0, 0, cw, ch);

  // Draw manor rooms in matching antique-gold blueprint style
  const REPLAY_SHORT_ROOM = {
    星空观象台: '观象台',
    古典图书馆: '图书馆',
    庄园厨房: '厨房',
    玻璃花房: '花房',
    肖像画廊: '画廊',
    红毯宴会厅: '宴会厅',
    雪茄会客厅: '会客厅',
    古堡礼拜堂: '礼拜堂',
    壁炉书房: '书房',
    月光后花园: '后花园',
    幽暗地窖: '地窖',
    配电室: '配电室',
    古董茶室: '茶室'
  };
  ctx.save();
  ctx.font = 'bold 8.5px "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'top';
  for (const r of ROOMS) {
    ctx.fillStyle = frame.lightsOut
      ? 'rgba(26, 22, 38, 0.42)'
      : r.id === 'dining'
        ? 'rgba(104, 30, 46, 0.42)'
        : 'rgba(46, 38, 60, 0.56)';
    ctx.fillRect(r.x * sx, r.y * sy, r.w * sx, r.h * sy);
    ctx.strokeStyle = 'rgba(168, 144, 112, 0.34)';
    ctx.lineWidth = 1;
    ctx.strokeRect(r.x * sx, r.y * sy, r.w * sx, r.h * sy);
    ctx.fillStyle = 'rgba(232, 214, 180, 0.72)';
    ctx.fillText(REPLAY_SHORT_ROOM[r.name] || r.name.slice(-3), (r.x + r.w / 2) * sx, r.y * sy + 3);
  }
  ctx.restore();

  // Draw closed doors
  for (const d of frame.closedDoors || []) {
    ctx.fillStyle = '#f43f5e';
    ctx.fillRect(d.x * sx, d.y * sy, Math.max(3, d.w * sx), Math.max(3, d.h * sy));
  }

  // Draw coach AI's exact vision radius circle (preserving lights-out shrinkage)
  const visRad = (frame.lightsOut ? LIGHTS_VISION_RADIUS : NORMAL_VISION_RADIUS) * ((sx + sy) / 2);
  ctx.save();
  ctx.beginPath();
  ctx.arc(frame.myX * sx, frame.myY * sy, visRad, 0, Math.PI * 2);
  ctx.fillStyle = frame.lightsOut ? 'rgba(244, 63, 94, 0.12)' : 'rgba(232, 201, 140, 0.13)';
  ctx.fill();
  ctx.strokeStyle = frame.lightsOut ? 'rgba(251, 113, 133, 0.6)' : 'rgba(232, 201, 140, 0.62)';
  ctx.lineWidth = 1.2;
  ctx.stroke();
  ctx.restore();

  // Draw heard proximity sounds
  for (const s of frame.heardSounds || []) {
    ctx.beginPath();
    ctx.arc(s.x * sx, s.y * sy, 14, 0, Math.PI * 2);
    ctx.strokeStyle = '#fb7185';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.fillStyle = '#fda4af';
    ctx.font = 'bold 9px sans-serif';
    ctx.fillText(`声·${s.roomName}`, s.x * sx + 6, s.y * sy - 4);
  }

  // Draw visible corpses
  for (const b of frame.visibleBodies || []) {
    ctx.fillStyle = '#f43f5e';
    ctx.beginPath();
    ctx.arc(b.x * sx, b.y * sy, 5, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#fecdd3';
    ctx.font = 'bold 9px sans-serif';
    ctx.fillText(`倒地·${b.victimName}`, b.x * sx + 6, b.y * sy + 3);
  }

  // Draw ONLY visible characters (using perceived display identity — two "2号" stay two "2号"!)
  // Place name labels with 12-slot collision avoidance (dots + other labels) so 8-player crowds stay readable.
  const visPlayers = frame.visiblePlayers || [];
  const dotCoords = visPlayers.map((p) => ({ x: p.x * sx, y: p.y * sy }));
  for (let i = 0; i < visPlayers.length; i++) {
    const p = visPlayers[i];
    const { x: px, y: py } = dotCoords[i];
    ctx.beginPath();
    ctx.arc(px, py, p.isSelf ? 6 : 5, 0, Math.PI * 2);
    ctx.fillStyle = p.color || '#fff';
    ctx.fill();
    ctx.strokeStyle = p.isSelf ? '#e8c98c' : '#fff';
    ctx.lineWidth = p.isSelf ? 2 : 1;
    ctx.stroke();
  }

  const placedLabels = [];
  const labelW = 28;
  const labelH = 12;
  const offsets = [
    [7, 3],
    [-29, 3],
    [-11, -10],
    [-11, 16],
    [10, -10],
    [10, 16],
    [-31, -10],
    [-31, 16],
    [18, 3],
    [-40, 3],
    [-11, -22],
    [-11, 28]
  ];
  ctx.font = 'bold 10px sans-serif';
  for (let i = 0; i < visPlayers.length; i++) {
    const p = visPlayers[i];
    const { x: px, y: py } = dotCoords[i];
    let lx = Math.max(2, Math.min(cw - labelW - 2, px + 7));
    let ly = Math.max(labelH, Math.min(ch - 2, py + 3));
    let bestScore = Infinity;
    for (const [dx, dy] of offsets) {
      const cx = Math.max(2, Math.min(cw - labelW - 2, px + dx));
      const cy = Math.max(labelH, Math.min(ch - 2, py + dy));
      const labelHits = placedLabels.filter(
        (b) => Math.abs(b.x - cx) < labelW && Math.abs(b.y - cy) < labelH
      ).length;
      const dotHits = dotCoords.filter(
        (d, j) => j !== i && d.x >= cx - 5 && d.x <= cx + labelW + 3 && d.y >= cy - labelH && d.y <= cy + 4
      ).length;
      const score = labelHits * 10 + dotHits * 3;
      if (score < bestScore) {
        bestScore = score;
        lx = cx;
        ly = cy;
        if (score === 0) break;
      }
    }
    placedLabels.push({ x: lx, y: ly });
    const distToDot = Math.hypot(lx + 10 - px, ly - 4 - py);
    if (distToDot > 18) {
      ctx.beginPath();
      ctx.moveTo(px, py);
      ctx.lineTo(lx + 10, ly - 4);
      ctx.strokeStyle = 'rgba(232, 201, 140, 0.45)';
      ctx.lineWidth = 0.9;
      ctx.stroke();
    }
    ctx.lineWidth = 2.4;
    ctx.strokeStyle = 'rgba(10, 8, 16, 0.9)';
    ctx.strokeText(p.name, lx, ly);
    ctx.fillStyle = '#fff';
    ctx.fillText(p.name, lx, ly);
  }

  if (els.replayCaption) {
    els.replayCaption.textContent = `[${frame.time}] ${frame.lightsOut ? '停电 · ' : ''}${frame.highlight}`;
  }
  if (els.replayFramesList) {
    els.replayFramesList.querySelectorAll('.replay-frame-btn').forEach((btn, idx) => {
      btn.classList.toggle('active', idx === coachReplayIdx);
    });
  }
}

function syncCoachReplay(replayPayload, replayKey = '') {
  if (replayPayload && typeof replayPayload === 'object' && !Array.isArray(replayPayload) && replayPayload.unchanged) {
    if (replayPayload.key && replayPayload.key === lastCoachReplayKey && coachReplayFrames.length > 0) {
      els.btnCoachReplay?.classList.remove('hidden');
      return;
    }
    replayPayload = null;
  }
  const hasFrames = Array.isArray(replayPayload) && replayPayload.length > 0;
  els.btnCoachReplay?.classList.toggle('hidden', !hasFrames);
  if (!hasFrames) {
    coachReplayFrames = [];
    lastCoachReplayKey = '';
    coachReplayIdx = 0;
    coachReplayOpen = false;
    stopCoachReplayPlay();
    els.coachReplayDrawer?.classList.add('hidden');
    if (els.replayFramesList) els.replayFramesList.innerHTML = '';
    return;
  }
  const key = replayKey || replayPayload.map((f) => `${f.sec}:${f.highlight}`).join('|');
  if (key !== lastCoachReplayKey) {
    lastCoachReplayKey = key;
    coachReplayFrames = replayPayload;
    coachReplayIdx = 0;
    stopCoachReplayPlay();
    if (els.replayFramesList) {
      els.replayFramesList.innerHTML = replayPayload
        .map(
          (f, idx) =>
            `<button type="button" class="replay-frame-btn ${idx === coachReplayIdx ? 'active' : ''}" data-ridx="${idx}"><strong>${esc(
              f.time
            )}</strong> ${esc(f.highlight)}</button>`
        )
        .join('');
    }
    if (coachReplayOpen) renderCoachReplayFrame();
  }
}

function updateMeetingUI(state) {
  const m = state.meeting;
  syncCoachReplay(state.coachReplay, state.coachReplayKey || '');
  const isVote = state.phase === 'vote';
  const meetTitleText = m.reason === 'body' ? '断电倒地案 · 圆桌对质' : '庄园紧急会议';
  if (els.meetTitle.dataset.lastLabel !== meetTitleText) {
    els.meetTitle.dataset.lastLabel = meetTitleText;
    els.meetTitle.innerHTML = `${uiIcon(m.reason === 'body' ? 'bolt' : 'bell', 'ui-ico-sm')}<span>${meetTitleText}</span>`;
  }
  els.meetSub.textContent =
    m.reason === 'body'
      ? `报警人：${m.reporterName} · 被害者：${m.victimName} · 地点：${m.location}`
      : `发起人：${m.reporterName}`;

  els.btnMeetReveal?.classList.toggle('hidden', !state.canRevealSpectator);
  els.btnMeetLobby?.classList.toggle('hidden', !state.isHost);
  const phaseKind = isVote ? 'vote' : m.inFollowUp ? 'followup' : 'discuss';
  const phaseLabel = isVote
    ? m.votingBusy
      ? `全员 AI 并行定票中（剩 ${m.timeLeft}s）`
      : `AI 陆续落票中（剩 ${m.timeLeft}s）`
    : m.inFollowUp
      ? `自由追问与回应 (${m.followUpCount || 0}/${m.followUpMax || 3})`
      : 'AI 轮流陈述中';
  if (els.meetPhasePill.dataset.lastLabel !== phaseLabel) {
    els.meetPhasePill.dataset.lastLabel = phaseLabel;
    const pIcon = phaseKind === 'vote' ? 'vote' : phaseKind === 'followup' ? 'flame' : 'mic';
    els.meetPhasePill.innerHTML = `${uiIcon(pIcon, 'ui-ico-sm')}<span>${esc(phaseLabel)}</span>`;
  }
  els.meetPhasePill.classList.toggle('phase-vote', phaseKind === 'vote');
  els.meetPhasePill.classList.toggle('phase-followup', phaseKind === 'followup');

  const curSpeaker = state.players.find((p) => p.id === m.currentSpeakerId);
  let bannerText = '';
  let bannerIcon = 'mic';
  if (isVote) {
    bannerIcon = 'vote';
    bannerText = m.votingBusy
      ? '全部 AI 发言完毕，正在综合全场证据并行定票…'
      : '各位 AI 选手正在陆续落票，全员落票后立即公布放逐结果';
  } else if (curSpeaker) {
    bannerIcon = m.inFollowUp ? 'flame' : 'mic';
    bannerText = m.inFollowUp
      ? `自由追问 · 正在聆听【${curSpeaker.name}】回应${m.liveSpeech ? '（实时流式输出中…）' : '…'}`
      : `正在聆听【${curSpeaker.name}】发言${m.liveSpeech ? '（实时流式输出中…）' : '…'}`;
  } else {
    bannerIcon = m.inFollowUp ? 'flame' : 'bell';
    bannerText = m.inFollowUp ? '正在等待下一位插话回应…' : '正在整理刚才的发言，准备下一位…';
  }
  const showSpeakerPortrait = Boolean(!isVote && curSpeaker?.color);
  els.speakerPortraitWrap?.classList.toggle('hidden', !showSpeakerPortrait);
  els.speakerBanner?.classList.toggle('has-portrait', showSpeakerPortrait);
  if (showSpeakerPortrait && els.speakerPortrait) {
    const nextSrc = getBigPortraitUrl(curSpeaker.color);
    if (els.speakerPortrait.dataset.src !== nextSrc) {
      els.speakerPortrait.dataset.src = nextSrc;
      els.speakerPortrait.src = nextSrc;
      els.speakerPortrait.classList.remove('is-swapping');
      void els.speakerPortrait.offsetWidth;
      els.speakerPortrait.classList.add('is-swapping');
    }
    els.speakerBanner.style.setProperty('--speaker-tint', readableColor(curSpeaker.color));
  }
  if (bannerText && els.speakerBannerText && els.speakerBannerText.dataset.lastLabel !== bannerText) {
    els.speakerBannerText.dataset.lastLabel = bannerText;
    els.speakerBannerText.innerHTML = `${uiIcon(bannerIcon, 'ui-ico-sm')}<span>${esc(bannerText)}</span>`;
  }

  updateWhisperWidgets(state.me, state.phase);

  const aliveCount = state.players.filter((p) => p.alive).length;
  if (els.tableCenterPlaque) {
    const plaqueText = isVote
      ? `落票 ${m.votedIds.length}/${aliveCount}`
      : curSpeaker
        ? `${curSpeaker.name} 发言中`
        : '圆桌对质';
    if (els.tableCenterPlaque.dataset.lastLabel !== plaqueText) {
      els.tableCenterPlaque.dataset.lastLabel = plaqueText;
      const pqIcon = isVote ? 'vote' : curSpeaker ? 'mic' : 'bell';
      els.tableCenterPlaque.innerHTML = `${uiIcon(pqIcon, 'ui-ico-xs')}<span>${esc(plaqueText)}</span>`;
    }
  }

  const canPushOrder = Boolean(!isVote && state.me?.alive && (state.me?.whispersLeft ?? 0) > 0);
  els.meetPushHint.classList.toggle('hidden', !canPushOrder);
  const gridKey = [
    isVote ? 1 : 0,
    canPushOrder ? 1 : 0,
    m.currentSpeakerId || '',
    m.votedIds.join(','),
    ...state.players.map((p) => `${p.id}:${p.alive ? 1 : 0}:${p.talking ? 1 : 0}:${p.roleId}:${suspectNotes.get(p.name) || ''}`)
  ].join('|');

  if (gridKey !== lastSuspectGridKey) {
    lastSuspectGridKey = gridKey;
    const total = state.players.length || 1;
    const chairSlots = CHAIR_SLOTS_BY_COUNT[total] || null;
    els.suspectGrid.innerHTML = state.players
      .map((p, idx) => {
        const ang = chairSlots
          ? -Math.PI / 2 + (chairSlots[idx] / 8) * Math.PI * 2
          : -Math.PI / 2 + (idx / total) * Math.PI * 2;
        const lx = (50 + Math.cos(ang) * 37.5).toFixed(1);
        const ly = (50 + Math.sin(ang) * 36.5).toFixed(1);
        const voted = m.votedIds.includes(p.id);
        const isSpeaking = !isVote && m.currentSpeakerId === p.id;
        const isMine = p.id === state.selfId;
        const cls = `table-seat ${p.alive ? '' : 'dead'} ${isSpeaking ? 'speaking' : ''} ${isMine ? 'my-fighter' : ''}`;
        const roleBadge =
          p.roleId !== 'unknown'
            ? `<span style="font-size:10px;color:${
                isDuckRole(p.roleId)
                  ? '#fb7185'
                  : p.roleId === 'pelican'
                    ? '#c084fc'
                    : p.roleId === 'dodo'
                      ? '#fde047'
                      : p.roleId === 'detective'
                        ? '#34d399'
                        : '#7dd3fc'
              }">[${esc(p.roleName)}]</span>`
            : '';
        const cornerIcon = !p.alive
          ? 'dead'
          : isSpeaking
            ? 'mic'
            : voted
              ? 'check'
              : p.id === m.reporterId
                ? 'bell'
                : isMine
                  ? 'earpiece'
                  : '';
        const cornerCls = !p.alive ? 'is-dead' : isSpeaking ? 'is-speaking' : voted ? 'is-voted' : '';
        const note = NOTE_META[suspectNotes.get(p.name) || ''];
        const showPush = canPushOrder && p.alive && !isMine;
        const pTint = readableColor(p.color);
        return `
        <div class="${cls}" style="left:${lx}%;top:${ly}%" data-seat-name="${esc(p.name)}" title="点击切换个人嫌疑标记（好/疑/狼）">
          <div class="seat-avatar-wrap">
            ${avatarBustHtml(p.color, 'seat-avatar', pTint)}
            ${cornerIcon ? `<span class="seat-corner-badge ${cornerCls}">${uiIcon(cornerIcon, 'ui-ico-xs')}</span>` : ''}
            ${showPush ? `<button type="button" class="seat-push-btn" data-push-name="${esc(p.name)}" title="填入拉票密令：把票投给${esc(p.name)}">${uiIcon('target', 'ui-ico-xs')}</button>` : ''}
          </div>
          <div class="seat-label"><span style="color:${pTint}">${esc(p.name)}</span>${roleBadge}</div>
          ${
            !isMine
              ? `<span class="seat-note-chip ${note.cls}">${note.cls !== 'none' ? '<i class="note-dot"></i>' : ''}${note.txt}</span>`
              : '<span class="seat-note-chip good">我的AI</span>'
          }
        </div>`;
      })
      .join('');
  }

  const tKey = m.transcript.map((t) => t.id).join(',');
  if (tKey !== lastTranscriptKey) {
    lastTranscriptKey = tKey;
    const renderBubbleHtml = (t) => {
      const speedTag =
        t.source === 'llm' && t.latencyMs
          ? `<span class="speed-tag">${(t.latencyMs / 1000).toFixed(1)}s</span>`
          : t.source === 'local'
            ? '<span class="speed-tag local">瞬算</span>'
            : '';
      const followTag = t.isFollowUp
        ? `<span class="follow-tag">追问回应${t.replyToName ? ` · 回应${esc(t.replyToName)}` : ''}</span>`
        : '';
      const tTint = readableColor(t.color);
      return `
        <div class="speech-bubble ${t.isFollowUp ? 'is-followup' : ''}" data-tid="${esc(t.id)}" style="border-left-color:${tTint}">
          <div class="speech-row">
            ${avatarBustHtml(t.color, 'mini-avatar', tTint)}
            <div class="speech-content">
              <div><strong style="color:${tTint}">${esc(t.speakerName)}</strong>${followTag}${speedTag}：${esc(t.text)}</div>
              ${t.thought ? `<div class="speech-thought">内心：${esc(t.thought)}</div>` : ''}
            </div>
          </div>
        </div>`;
    };
    const isPrefixAppend =
      renderedTranscriptIds.size > 0 &&
      m.transcript.length >= renderedTranscriptIds.size &&
      m.transcript.slice(0, renderedTranscriptIds.size).every((t) => renderedTranscriptIds.has(t.id));
    if (!isPrefixAppend) {
      els.transcriptList.innerHTML = m.transcript.map(renderBubbleHtml).join('');
      renderedTranscriptIds = new Set(m.transcript.map((t) => t.id));
    } else {
      const freshHtml = m.transcript
        .filter((t) => !renderedTranscriptIds.has(t.id))
        .map((t) => {
          renderedTranscriptIds.add(t.id);
          return renderBubbleHtml(t);
        })
        .join('');
      if (freshHtml) els.transcriptList.insertAdjacentHTML('beforeend', freshHtml);
    }
    requestAnimationFrame(() => {
      els.transcriptList.scrollTop = els.transcriptList.scrollHeight;
    });

    const newest = m.transcript.at(-1);
    if (newest && !spokenIds.has(newest.id)) {
      spokenIds.add(newest.id);
      audio.speakAI(newest.speakerName, newest.text);
    }
  }

  if (m.liveSpeech) {
    const liveTint = readableColor(m.liveSpeech.color);
    els.liveSpeechBox.classList.remove('hidden');
    els.liveSpeechBox.style.borderLeftColor = liveTint;
    const text = m.liveSpeech.text ? esc(m.liveSpeech.text) : '快速组织语言中…';
    els.liveSpeechBox.innerHTML = `<strong style="color:${liveTint}">${esc(
      m.liveSpeech.speakerName
    )}</strong>：${text}<span class="stream-cursor">▍</span>`;
  } else {
    els.liveSpeechBox.classList.add('hidden');
  }

  const showGhost = Boolean(state.omniscient);
  els.ghostChatWrap.classList.toggle('hidden', !showGhost);
  if (showGhost) {
    const gKey = (state.ghostChat || []).map((g) => g.id).join(',');
    if (gKey !== lastGhostChatKey) {
      lastGhostChatKey = gKey;
      els.ghostChatList.innerHTML = (state.ghostChat || []).length
        ? state.ghostChat
            .map(
              (g) =>
                `<div class="chat-line"><strong style="color:${readableColor(g.color)}">${esc(g.name)}</strong>：${esc(g.text)}</div>`
            )
            .join('')
        : '<div class="chat-empty">淘汰教练和上帝观战者可以在此悄悄吐槽…</div>';
      els.ghostChatList.scrollTop = els.ghostChatList.scrollHeight;
    }
  }
}

function renderSummary(sum) {
  lastSummary = sum;
  const w = document.getElementById('sum-winner');
  w.textContent = plainLabel(
    sum.headline ||
    (sum.winner === 'goose'
      ? '✨ 好人阵营胜利！庄园重归安宁！'
      : sum.winner === 'dodo'
        ? '🤡 呆呆鸟单人截胡获胜！全场被耍得团团转！'
        : sum.winner === 'pelican'
          ? '🦅 鹈鹕锁定胜局！中立单人独赢！'
          : '🦆 坏鸭阵营胜利！古典庄园沦陷！')
  );
  w.style.color =
    sum.winner === 'goose'
      ? '#86efac'
      : sum.winner === 'dodo'
        ? '#e8c98c'
        : sum.winner === 'pelican'
          ? '#c4b5fd'
          : '#fda4af';
  const durMin = Math.floor((sum.durationSec || 0) / 60);
  const durSec = (sum.durationSec || 0) % 60;
  const durLabel = sum.durationSec ? ` · 用时 ${durMin > 0 ? `${durMin}分` : ''}${durSec}秒` : '';
  document.getElementById('sum-reason').textContent = `${sum.reason}${durLabel}`;

  const roster = sum.roster || [];
  const winners = pickWinners(sum.winner, roster);
  const mvp = pickMvp(winners);
  renderWinnersRow(winners, mvp);

  document.getElementById('sum-roster').innerHTML = roster
    .map((p, i) => {
      const parts = [p.alive ? '存活至终局' : esc(p.deathReason || '已淘汰')];
      if (p.roleId === 'pelican') {
        parts.push(`吞过 ${p.swallowCount ?? 0}`);
      } else if (p.faction === 'duck') {
        parts.push(`击杀 ${p.kills}`);
      } else if (p.faction === 'goose') {
        if (p.roleId === 'sheriff' || p.kills > 0) parts.push(`击杀 ${p.kills}`);
        parts.push(`任务 ${p.tasksDone}`);
      }
      const mvpTag = p === mvp ? '<span class="mvp-chip">MVP</span>' : '';
      const coachTag = p.isHuman
        ? `<span class="sum-coach-pill human">教练 ${esc(p.coachName || '真人')}</span>`
        : `<span class="sum-coach-pill">系统 AI</span>`;
      const modelTag = `<span class="sum-model-pill">${esc(p.llmModel || '内置瞬算')}</span>`;
      const pTint = readableColor(p.color);
      return `
      <div class="sum-person ${p === mvp ? 'is-mvp' : ''}" style="border-left-color:${pTint};--i:${i}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
          <div style="display:flex;align-items:center;gap:7px;min-width:0">
            ${avatarBustHtml(p.color, 'mini-avatar', pTint)}
            <strong style="color:${pTint};font-size:14px">${esc(p.name)}</strong>${mvpTag}
          </div>
          <span style="font-size:11px;font-weight:700;padding:1px 7px;border-radius:999px;background:rgba(255,255,255,0.08);color:${
            p.faction === 'duck'
              ? '#fda4af'
              : p.roleId === 'pelican'
                ? '#d8b4fe'
                : p.faction === 'neutral'
                  ? '#fff1cc'
                  : '#6ee7b7'
          }">${p.roleName}</span>
        </div>
        <div class="sum-coach-row">${coachTag}${modelTag}</div>
        <div style="color:#9389a1;margin-top:6px;font-size:11.5px">${parts.join(' · ')}</div>
      </div>`;
    })
    .join('');

  if (els.sumSwingsSec && els.sumSwings) {
    const allSwings = [];
    for (const mr of sum.meetings || []) {
      for (const sw of mr.voteSwings || []) {
        allSwings.push({ ...sw, round: mr.round });
      }
    }
    els.sumSwingsSec.classList.toggle('hidden', allSwings.length === 0);
    els.sumSwings.innerHTML = allSwings
      .map((sw) => {
        const desc = describeVoteSwing(sw);
        const preLabel = sw.preSource === 'rule_estimate' ? '讨论前规则估算' : '讨论前初步倾向';
        return `
      <div class="swing-card">
        <div><strong>第${sw.round}轮</strong> · <strong style="color:${readableColor(sw.voterColor)}">${esc(sw.voterName)}</strong>：${preLabel} <b>${esc(
          sw.fromName
        )}</b> → 最终落票 <b>${esc(sw.toName)}</b></div>
        ${desc.note ? `<div class="swing-catalyst">${esc(desc.note)}</div>` : ''}
      </div>`;
      })
      .join('');
  }

  if (els.sumTimeline) {
    const events = sum.timeline || [];
    const TIMELINE_COLLAPSE_LIMIT = 10;
    const renderTimelineRow = (ev, extraClass = '') => `
      <div class="timeline-item kind-${esc(ev.kind || 'info')}${extraClass}">
        <span class="timeline-time">${esc(ev.time || '00:00')}</span>
        <span class="timeline-dot" aria-hidden="true"></span>
        ${ev.room ? `<span class="timeline-room">${esc(ev.room)}</span>` : ''}
        <span class="timeline-text">${esc(ev.text || '')}</span>
      </div>`;
    if (!events.length) {
      els.sumTimeline.innerHTML = '<div style="font-size:12px;color:#a8a29e">本局风平浪静，尚未触发特殊事件便已结束。</div>';
    } else if (events.length <= TIMELINE_COLLAPSE_LIMIT) {
      els.sumTimeline.innerHTML = events.map((ev) => renderTimelineRow(ev)).join('');
    } else {
      const hiddenCount = events.length - TIMELINE_COLLAPSE_LIMIT;
      els.sumTimeline.innerHTML =
        events
          .map((ev, idx) => renderTimelineRow(ev, idx >= TIMELINE_COLLAPSE_LIMIT ? ' timeline-extra hidden' : ''))
          .join('') +
        `<button type="button" class="timeline-collapse-btn" data-expanded="0" data-count="${hiddenCount}">▾ 展开其余 ${hiddenCount} 条时间线</button>`;
    }
  }

  const roundMetaMap = new Map();
  const roundGroups = [];
  const groupByRound = new Map();
  const allMeetingQuotes = [];
  for (const mr of sum.meetings || []) {
    const r = mr.round || 1;
    roundMetaMap.set(r, mr);
    for (const t of mr.transcript || []) {
      allMeetingQuotes.push({ ...t, round: r });
    }
  }
  const displayQuotes = allMeetingQuotes.length
    ? allMeetingQuotes
    : (sum.quotes || []).map((q) => ({ ...q, round: q.round || 1 }));
  window.__lastSummaryQuotes = displayQuotes;

  displayQuotes.forEach((q, idx) => {
    const r = q.round || 1;
    if (!groupByRound.has(r)) {
      const group = { round: r, meta: roundMetaMap.get(r) || null, items: [] };
      groupByRound.set(r, group);
      roundGroups.push(group);
    }
    groupByRound.get(r).items.push({ q, idx });
  });

  const sumQuotesEl = document.getElementById('sum-quotes');
  if (sumQuotesEl) {
    sumQuotesEl.innerHTML = roundGroups.length
      ? roundGroups
          .map((grp, gIdx) => {
            const isOpen = gIdx === 0;
            const mr = grp.meta;
            const summaryParts = [];
            if (mr?.reason === 'body' && mr?.victimName) {
              summaryParts.push(`${mr.reporterName || ''}报案（${mr.victimName}${mr.location ? ' @ ' + mr.location : ''}）`);
            } else if (mr?.reason === 'emergency') {
              summaryParts.push(`${mr.reporterName || ''}紧急摇铃`);
            }
            if (mr?.ejectTitle) summaryParts.push(mr.ejectTitle);
            const summaryText = summaryParts.join(' · ');
            const itemsHtml = grp.items
              .map(({ q, idx }) => {
                const qTint = readableColor(q.color);
                return `
              <div class="speech-bubble quote-checkable" data-qidx="${idx}" style="border-left-color:${qTint}">
                <div class="quote-main">
                  <div><span class="quote-check-hint">核对</span><strong style="color:${qTint}">${esc(
                    q.speakerName
                  )}</strong>（${esc(q.roleName || '')}${q.isFollowUp ? ' · 追问' : ''}）：“${esc(q.text)}”</div>
                  <div class="speech-thought">真实内心：${esc(q.thought || '（无）')}</div>
                </div>
                <div class="quote-fact-inline hidden"></div>
              </div>`;
              })
              .join('');
            return `
            <div class="quote-round-group${isOpen ? ' open' : ''}" data-round="${grp.round}">
              <button type="button" class="quote-round-header" aria-expanded="${isOpen ? 'true' : 'false'}">
                <span class="quote-round-meta">
                  <span class="quote-round-badge">第 ${grp.round} 轮圆桌</span>
                  ${summaryText ? `<span class="quote-round-summary">${esc(summaryText)}</span>` : ''}
                  <span class="quote-round-count">${grp.items.length} 条发言</span>
                </span>
                <span class="quote-round-toggle">${isOpen ? '▾ 收起本轮' : '▸ 展开本轮'}</span>
              </button>
              <div class="quote-round-body">${itemsHtml}</div>
            </div>`;
          })
          .join('')
      : '<div style="font-size:12px;color:#a8a29e">本局尚未召开圆桌辩论就已分出胜负！</div>';
  }
}

function buildInlineFactCheckHtml(quote, sum) {
  if (!quote || !sum) return '';
  const round = quote.round || 1;
  const fc = sum.factCheck || {};
  const trail = fc.roomTrails?.[round]?.[quote.speakerName] || [];
  const trailHtml = trail.length
    ? trail.map((seg) => `${esc(seg.startTime)}-${esc(seg.endTime)} <b>${esc(seg.room)}</b>`).join(' → ')
    : '本轮未采集到移动轨迹';

  // Find every other seat mentioned in this testimony (e.g. "我和6号一直在一起")
  const mentioned = [...new Set([...String(quote.text || '').matchAll(/([1-8]号)/g)].map((m) => m[1]))].filter(
    (n) => n !== quote.speakerName
  );
  const pairsRound = fc.pairCoTravel?.[round] || {};
  const pairBlocks = mentioned.map((otherName) => {
    const keyA = `${quote.speakerName}|${otherName}`;
    const keyB = `${otherName}|${quote.speakerName}`;
    const forward = Boolean(pairsRound[keyA]);
    const rec = pairsRound[keyA] || pairsRound[keyB] || null;
    if (!rec || !rec.shared?.length) {
      return `<div class="fact-pair-row">与 <b>${esc(otherName)}</b> 同行记录：第${round}轮未同房近距离同行</div>`;
    }
    const segs = rec.shared
      .map((s) => `${esc(s.startTime)}-${esc(s.endTime)} 在<b>${esc(s.room)}</b>`)
      .join('；');
    let splitTxt = '本轮记录结束前未分开';
    if (rec.split) {
      const myRoom = forward ? rec.split.roomA : rec.split.roomB;
      const otherRoom = forward ? rec.split.roomB : rec.split.roomA;
      splitTxt = `${esc(rec.split.time)} 分开（${esc(quote.speakerName)}在${esc(myRoom)}，${esc(otherName)}在${esc(otherRoom)}）`;
    }
    return `<div class="fact-pair-row">与 <b>${esc(otherName)}</b> 实际同行：${segs}。<br/>分开节点：${splitTxt}</div>`;
  });

  const morphNotes = (fc.morphLog || [])
    .filter((m) => m.round === round && (m.realName === quote.speakerName || m.asName === quote.speakerName || mentioned.includes(m.asName)))
    .map(
      (m) =>
        `<div class="fact-pair-row">伪装记录：${esc(m.startTime)}-${esc(m.endTime)} ${esc(m.realName)} 在${esc(m.room)}曾伪装成 <b>${esc(
          m.asName
        )}</b></div>`
    );

  return `
    <div class="fact-col-title">真实行动记录 · 第${round}轮（对照判断记错或撒谎）</div>
    <div class="fact-box">
      <div><b>${esc(quote.speakerName)}</b> 实际路线：${trailHtml}</div>
      ${pairBlocks.join('')}
      ${morphNotes.join('')}
    </div>`;
}

function describeVoteSwing(sw) {
  const preLabel = sw.preSource === 'rule_estimate' ? '讨论前规则估算' : '讨论前初步倾向';
  const base = `第${sw.round || 1}轮 · ${sw.voterName}：${preLabel} ${sw.fromName} → 最终落票 ${sw.toName}`;
  if (sw.catalyst?.kind === 'coach_whisper') {
    return {
      base,
      note: `${sw.catalyst.speakerName || '执行教练密令'}：“${sw.catalyst.text}”`,
      kind: 'causal'
    };
  }
  if (sw.catalyst?.kind === 'speech') {
    return {
      base,
      note: `受 ${sw.catalyst.speakerName} 发言影响：“${sw.catalyst.text}”`,
      kind: 'causal'
    };
  }
  const rel = (sw.relatedSpeeches || [])[0];
  if (rel) {
    return {
      base,
      note: `同期相关发言（仅供查证）· ${rel.speakerName}：“${rel.text}”`,
      kind: 'related'
    };
  }
  return { base, note: '', kind: 'none' };
}

function formatBattleReport(sum) {
  if (!sum) return '';
  const roster = sum.roster || [];
  const winners = pickWinners(sum.winner, roster);
  const mvp = pickMvp(winners);
  const durMin = Math.floor((sum.durationSec || 0) / 60);
  const durSec = (sum.durationSec || 0) % 60;
  const title =
    sum.headline ||
    (sum.winner === 'goose'
      ? '好人阵营胜利'
      : sum.winner === 'dodo'
        ? '呆呆鸟单人截胡获胜'
        : sum.winner === 'pelican'
          ? '鹈鹕单人独赢'
          : '坏鸭阵营胜利');

  const lines = [
    `🏰《AI 娘庄园 · 推理对决》战报`,
    `🏆 结局：${title}（${sum.reason}）`,
    sum.durationSec ? `⏱️ 用时：${durMin > 0 ? `${durMin}分` : ''}${durSec}秒` : '',
    mvp ? `⭐ 本场 MVP：${mvp.name}【${mvp.roleName}】${mvp.isHuman ? `（教练：${mvp.coachName} / ${mvp.llmModel || '内置瞬算'}）` : ''}` : '',
    '',
    '📋 全员身份与大脑：',
    ...roster.map((p) => {
      const who = p.isHuman ? `教练:${p.coachName}` : '系统AI';
      const status = p.alive ? '存活' : p.deathReason || '淘汰';
      return `- ${p.name}【${p.roleName}】(${who} | ${p.llmModel || '内置瞬算'}) · ${status}`;
    })
  ].filter((x) => x !== undefined);

  const allSwings = [];
  for (const mr of sum.meetings || []) {
    for (const sw of mr.voteSwings || []) {
      allSwings.push({ ...sw, round: mr.round });
    }
  }
  if (allSwings.length) {
    lines.push('', '🔄 改票复盘：');
    for (const sw of allSwings) {
      const desc = describeVoteSwing(sw);
      lines.push(`- ${desc.base}${desc.note ? `（${desc.note}）` : ''}`);
    }
  }
  const timeline = (sum.timeline || []).slice(0, 12);
  if (timeline.length) {
    lines.push('', '📜 凶案时间线：');
    for (const ev of timeline) {
      lines.push(`- [${ev.time}] ${ev.icon} ${ev.room ? `(${ev.room}) ` : ''}${ev.text}`);
    }
  }
  const topQuote = (sum.quotes || []).slice(-1)[0];
  if (topQuote) {
    lines.push('', `💬 名场面：${topQuote.speakerName}(${topQuote.roleName}) 嘴上说“${topQuote.text}” / 内心：${topQuote.thought || '无'}`);
  }
  return lines.filter((l, i, arr) => l !== '' || (i > 0 && arr[i - 1] !== '')).join('\n');
}

function pickWinners(winner, roster) {
  if (winner === 'goose') return roster.filter((p) => p.faction === 'goose');
  if (winner === 'pelican') return roster.filter((p) => p.roleId === 'pelican');
  if (winner === 'dodo') return roster.filter((p) => p.roleId === 'dodo');
  return roster.filter((p) => p.faction === 'duck');
}

// MVP heuristic from summary data only: kills/swallows weigh 3, each finished task 1, surviving 1.
function mvpScore(p) {
  if (p.roleId === 'pelican') return (p.swallowCount ?? 0) * 3 + (p.alive ? 1 : 0);
  const tasks = p.faction === 'goose' ? p.tasksDone || 0 : 0;
  return (p.kills || 0) * 3 + tasks + (p.alive ? 1 : 0);
}

function pickMvp(winners) {
  let best = null;
  for (const p of winners) if (!best || mvpScore(p) > mvpScore(best)) best = p;
  return best;
}

function mvpReason(p) {
  if (p.roleId === 'pelican') return `吞过 ${p.swallowCount ?? 0}`;
  if (p.faction === 'goose' && !p.kills) return `任务 ${p.tasksDone || 0}`;
  if (p.kills) return `击杀 ${p.kills}`;
  return p.alive ? '存活到最后' : '关键贡献';
}

function renderWinnersRow(winners, mvp) {
  if (!els.sumWinners) return;
  els.sumWinners.innerHTML = winners
    .map((p) => {
      const isMvp = p === mvp;
      return `<div class="winner-face ${isMvp ? 'mvp' : ''} ${p.alive ? '' : 'fallen'}" style="--c:${p.color}">
        ${isMvp ? `<em class="mvp-tag">MVP · ${esc(mvpReason(p))}</em>` : ''}
        <img src="${getBigPortraitUrl(p.color)}" alt="" />
        <span>${esc(p.name)}</span>
      </div>`;
    })
    .join('');
}

function submitCoachWhisper(inputEl) {
  const txt = inputEl.value.trim();
  if (!txt) return;
  audio.ensure();
  send({ type: 'coach_whisper', text: txt });
  inputEl.value = '';
  whisperOpen = false;
  els.whisperPopover?.classList.add('hidden');
}

// Mobile Lobby Segmented Tabs & Clean HUD Popover Toggles
for (const tabBtn of document.querySelectorAll('.seg-tab')) {
  tabBtn.addEventListener('click', () => {
    const target = tabBtn.dataset.tab;
    for (const b of document.querySelectorAll('.seg-tab')) {
      b.classList.toggle('active', b === tabBtn);
      b.setAttribute('aria-selected', String(b === tabBtn));
    }
    for (const p of document.querySelectorAll('.tab-pane')) p.classList.toggle('active', p.dataset.pane === target);
  });
}
els.btnHudDetail?.addEventListener('click', () => {
  detailOpen = !detailOpen;
  els.hudDetailDrawer?.classList.toggle('hidden', !detailOpen);
  els.btnHudDetail.classList.toggle('open', detailOpen);
});
els.btnWhisperToggle?.addEventListener('click', () => {
  whisperOpen = !whisperOpen;
  els.whisperPopover?.classList.toggle('hidden', !whisperOpen);
  if (whisperOpen) els.roamWhisperInput?.focus();
});
els.hudSkillPills.addEventListener('click', (e) => {
  const orb = e.target.closest('.skill-orb.clickable');
  if (orb?.dataset.phrase) prefillWhisper(orb.dataset.phrase);
});
els.suspectGrid?.addEventListener('click', (e) => {
  const pushBtn = e.target.closest('.seat-push-btn');
  if (pushBtn?.dataset.pushName) {
    e.stopPropagation();
    audio.ensure();
    audio.playUiClick();
    const targetName = pushBtn.dataset.pushName;
    els.meetWhisperInput.value = `把票投给${targetName}，重点盘${targetName}`;
    els.meetWhisperInput.focus();
    return;
  }
  const seat = e.target.closest('.table-seat');
  const seatName = seat?.dataset.seatName;
  if (!seatName || seat.classList.contains('my-fighter')) return;
  audio.ensure();
  audio.playUiClick();
  const cur = suspectNotes.get(seatName) || '';
  const next = NOTE_CYCLE[(NOTE_CYCLE.indexOf(cur) + 1) % NOTE_CYCLE.length];
  if (next) suspectNotes.set(seatName, next);
  else suspectNotes.delete(seatName);
  lastSuspectGridKey = '';
  if (latestState?.meeting) updateMeetingUI(latestState);
});
els.hudSkillPills.addEventListener('keydown', (e) => {
  const orb = e.target.closest('.skill-orb.clickable');
  if (orb?.dataset.phrase && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    prefillWhisper(orb.dataset.phrase);
  }
});
els.coachHintClose?.addEventListener('click', () => {
  els.coachHint.classList.add('hidden');
  try {
    localStorage.setItem(STORAGE_COACH_HINT, '1');
  } catch {
    // storage blocked: hint just reappears next session
  }
});

// Lobby Events
renderColorPicker();
els.playerPersona.value = myPersona;
renderPersonaPresets();
els.playerPersona.addEventListener('input', () => {
  myPersona = els.playerPersona.value.trim().slice(0, 64) || PERSONA_PRESETS[0].style;
  renderPersonaPresets();
  scheduleHumanSync(450);
});
els.playerPersona.addEventListener('change', () => flushHumanSync());
els.playerPersona.addEventListener('blur', () => flushHumanSync());
els.totalPlayers.addEventListener('change', () => {
  const n = Number(els.totalPlayers.value || 6);
  if (n >= 7) els.duckCount.value = '2';
  syncDuckOption();
  syncLobbyRules();
  renderLobbyRoleControls(Boolean(latestState?.isHost));
});
els.duckCount.addEventListener('change', () => {
  syncLobbyRules();
  renderLobbyRoleControls(Boolean(latestState?.isHost));
});
els.lobbyPresets?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-preset-id]');
  if (!btn || !latestState?.isHost) return;
  const preset = LOBBY_PRESETS.find((p) => p.id === btn.dataset.presetId);
  if (!preset) return;
  els.totalPlayers.value = String(preset.totalPlayers);
  els.duckCount.value = String(preset.duckCount);
  syncDuckOption();
  lobbyEnabledRoles = { ...preset.enabledRoles };
  syncLobbyRules();
  renderLobbyRoleControls(true);
});
els.rolePoolChips?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-role-id]');
  if (!btn || !latestState?.isHost) return;
  const roleId = btn.dataset.roleId;
  if (!SPECIAL_ROLE_IDS.includes(roleId)) return;
  lobbyEnabledRoles[roleId] = !lobbyEnabledRoles[roleId];
  syncLobbyRules();
  renderLobbyRoleControls(true);
});
els.toggleSpectator?.addEventListener('change', () => {
  mySpectator = Boolean(els.toggleSpectator.checked);
  syncHuman();
});
els.humansOnline?.addEventListener('click', (e) => {
  const kickBtn = e.target.closest('.chip-kick-btn');
  if (!kickBtn || !latestState?.isHost) return;
  const targetId = kickBtn.dataset.kickId;
  if (targetId) send({ type: 'kick_human', targetId });
});
els.toggleRoomPublic?.addEventListener('change', syncLobbyRules);
els.toggleShareHostLlm.addEventListener('change', syncLobbyRules);

// Per-player independent Universal API (DeepSeek preset)
els.myLlmToggle.checked = Boolean(myLlm.enabled);
els.myLlmDrawer.classList.toggle('hidden', !myLlm.enabled);
els.myBaseUrl.value = myLlm.baseUrl;
els.myModel.value = myLlm.model;
els.myApiKey.value = myLlm.apiKey;
if (els.myRememberKey) els.myRememberKey.checked = rememberApiKey;
if (els.myThinkingEffort) els.myThinkingEffort.value = myLlm.thinkingEffort || 'none';
syncLlmPresetActive();
if (els.httpKeyWarning) {
  const isInsecurePublic =
    location.protocol !== 'https:' && !['localhost', '127.0.0.1'].includes(location.hostname);
  els.httpKeyWarning.classList.toggle('hidden', !isInsecurePublic);
}

els.myLlmToggle.addEventListener('change', () => {
  myLlm.enabled = els.myLlmToggle.checked;
  els.myLlmDrawer.classList.toggle('hidden', !myLlm.enabled);
  syncHuman();
});
els.myBaseUrl.addEventListener('input', () => {
  switchProviderBaseUrl(els.myBaseUrl.value, { syncNow: false });
});
els.myBaseUrl.addEventListener('change', () => {
  switchProviderBaseUrl(els.myBaseUrl.value, { syncNow: true });
});
els.myBaseUrl.addEventListener('blur', () => {
  switchProviderBaseUrl(els.myBaseUrl.value, { syncNow: true });
});
els.myModel.addEventListener('input', () => {
  myLlm.model = els.myModel.value;
  if (els.myModelSelect && [...els.myModelSelect.options].some((o) => o.value === myLlm.model)) {
    els.myModelSelect.value = myLlm.model;
  }
  scheduleHumanSync(450);
});
els.myModel.addEventListener('change', () => flushHumanSync());
els.myModel.addEventListener('blur', () => flushHumanSync());
els.myModelSelect?.addEventListener('change', () => {
  if (!els.myModelSelect.value) return;
  myLlm.model = els.myModelSelect.value;
  els.myModel.value = myLlm.model;
  syncHuman();
});
els.myThinkingEffort?.addEventListener('change', () => {
  myLlm.thinkingEffort = els.myThinkingEffort.value || 'none';
  syncHuman();
});
// Security + traffic hygiene: never stream partial API keys over WebSocket on every keystroke;
// persist in local/session state while typing and sync once on change/blur or before test/ready/start.
els.myApiKey.addEventListener('input', () => {
  myLlm.apiKey = els.myApiKey.value;
  humanDirty = true;
  saveMyLlm();
});
els.myApiKey.addEventListener('change', () => flushHumanSync());
els.myApiKey.addEventListener('blur', () => flushHumanSync());
els.myRememberKey?.addEventListener('change', () => {
  rememberApiKey = Boolean(els.myRememberKey.checked);
  saveMyLlm();
});
els.btnClearKey?.addEventListener('click', () => {
  myLlm.apiKey = '';
  providerKeyMap = {};
  els.myApiKey.value = '';
  rememberApiKey = false;
  if (els.myRememberKey) els.myRememberKey.checked = false;
  saveMyLlm();
  syncHuman(true);
  els.llmTestStatus.textContent = '已彻底清除本地与本房内存中的 API Key';
  els.llmTestStatus.style.color = '#6ee7b7';
});

els.btnFetchModels?.addEventListener('click', async () => {
  flushHumanSync();
  els.btnFetchModels.disabled = true;
  els.llmTestStatus.textContent = '正在向接口拉取可用模型列表…';
  els.llmTestStatus.style.color = '#e8c98c';
  try {
    const res = await fetch('/api/models', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(myLlm)
    });
    const data = await res.json();
    if (data.ok && Array.isArray(data.models) && data.models.length) {
      els.myModelSelect.innerHTML = data.models
        .map((m) => `<option value="${esc(m.id)}">${esc(m.id)}</option>`)
        .join('');
      els.myModelSelect.classList.remove('hidden');
      if (data.models.some((m) => m.id === myLlm.model)) {
        els.myModelSelect.value = myLlm.model;
      } else {
        myLlm.model = data.models[0].id;
        els.myModel.value = myLlm.model;
        els.myModelSelect.value = myLlm.model;
        syncHuman();
      }
      els.llmTestStatus.textContent = `已获取 ${data.models.length} 个模型（${data.latencyMs}ms），可在下拉框直接切换`;
      els.llmTestStatus.style.color = '#6ee7b7';
    } else {
      els.llmTestStatus.textContent = data.error || '未能获取模型列表';
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '获取模型列表失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnFetchModels.disabled = false;
  }
});

els.btnProbeThinking?.addEventListener('click', async () => {
  flushHumanSync();
  els.btnProbeThinking.disabled = true;
  els.llmTestStatus.textContent = '正在探测当前模型是否支持思考深度…';
  els.llmTestStatus.style.color = '#e8c98c';
  try {
    const res = await fetch('/api/probe-thinking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(myLlm)
    });
    const data = await res.json();
    if (data.ok && Array.isArray(data.levels) && data.levels.length) {
      const prev = myLlm.thinkingEffort || 'none';
      els.myThinkingEffort.innerHTML = data.levels
        .map((lv) => `<option value="${esc(lv.value)}">思考深度：${esc(lv.label)}</option>`)
        .join('');
      const nextVal = data.levels.some((lv) => lv.value === prev) ? prev : data.recommended || data.levels[0].value;
      els.myThinkingEffort.value = nextVal;
      myLlm.thinkingEffort = nextVal;
      syncHuman();
      els.llmTestStatus.textContent = data.note || '';
      els.llmTestStatus.style.color = data.supported ? '#6ee7b7' : '#e8c98c';
    } else {
      els.llmTestStatus.textContent = data.error || '探测思考深度失败';
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '探测思考深度请求失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnProbeThinking.disabled = false;
  }
});

for (const btn of els.myLlmDrawer.querySelectorAll('.preset-btn')) {
  btn.addEventListener('click', () => {
    switchProviderBaseUrl(btn.dataset.url, {
      nextModel: btn.dataset.model,
      nextThinking: btn.dataset.thinking || undefined,
      syncNow: true
    });
  });
}

els.btnTestLlm.addEventListener('click', async () => {
  flushHumanSync();
  els.btnTestLlm.disabled = true;
  els.llmTestStatus.textContent = `正在等模型回复，最多 ${MODEL_TEST_TIMEOUT_MS / 1000} 秒…`;
  els.llmTestStatus.style.color = '#e8c98c';
  try {
    const res = await fetch('/api/test-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(myLlm)
    });
    const data = await res.json();
    if (data.ok) {
      const thinkTag = data.observedReasoning ? ' · 已启用思维链' : '';
      els.llmTestStatus.textContent = `连接成功，模型回复用时 ${data.latencyMs}ms${thinkTag}`;
      els.llmTestStatus.style.color = '#6ee7b7';
    } else {
      els.llmTestStatus.textContent = data.error || '连接失败';
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '测速请求失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnTestLlm.disabled = false;
  }
});

els.btnCoachReplay?.addEventListener('click', () => {
  audio.ensure();
  audio.playUiClick();
  coachReplayOpen = !coachReplayOpen;
  els.coachReplayDrawer?.classList.toggle('hidden', !coachReplayOpen);
  if (coachReplayOpen && coachReplayFrames.length) {
    renderCoachReplayFrame();
  } else {
    stopCoachReplayPlay();
  }
});
els.btnReplayClose?.addEventListener('click', () => {
  coachReplayOpen = false;
  stopCoachReplayPlay();
  els.coachReplayDrawer?.classList.add('hidden');
});
els.btnReplayPrev?.addEventListener('click', () => {
  if (!coachReplayFrames.length) return;
  stopCoachReplayPlay();
  coachReplayIdx = (coachReplayIdx - 1 + coachReplayFrames.length) % coachReplayFrames.length;
  renderCoachReplayFrame();
});
els.btnReplayNext?.addEventListener('click', () => {
  if (!coachReplayFrames.length) return;
  stopCoachReplayPlay();
  coachReplayIdx = (coachReplayIdx + 1) % coachReplayFrames.length;
  renderCoachReplayFrame();
});
els.btnReplayPlay?.addEventListener('click', () => {
  if (!coachReplayFrames.length) return;
  if (coachReplayTimer) {
    stopCoachReplayPlay();
    return;
  }
  if (els.btnReplayPlay) els.btnReplayPlay.textContent = '暂停';
  coachReplayTimer = setInterval(() => {
    if (!coachReplayOpen || !coachReplayFrames.length) {
      stopCoachReplayPlay();
      return;
    }
    coachReplayIdx = (coachReplayIdx + 1) % coachReplayFrames.length;
    renderCoachReplayFrame();
  }, 1100);
});
els.replayFramesList?.addEventListener('click', (e) => {
  const btn = e.target.closest('.replay-frame-btn');
  if (!btn) return;
  stopCoachReplayPlay();
  coachReplayIdx = Number(btn.dataset.ridx) || 0;
  renderCoachReplayFrame();
});
els.sumTimeline?.addEventListener('click', (e) => {
  const btn = e.target.closest('.timeline-collapse-btn');
  if (!btn) return;
  const expanded = btn.dataset.expanded === '1';
  const count = Number(btn.dataset.count) || 0;
  els.sumTimeline.querySelectorAll('.timeline-extra').forEach((el) => {
    el.classList.toggle('hidden', expanded);
  });
  btn.dataset.expanded = expanded ? '0' : '1';
  btn.textContent = expanded ? `▾ 展开其余 ${count} 条时间线` : '▴ 收起多余时间线';
});

document.getElementById('sum-quotes')?.addEventListener('click', (e) => {
  const roundBtn = e.target.closest('.quote-round-header');
  if (roundBtn) {
    const group = roundBtn.closest('.quote-round-group');
    if (!group) return;
    const wasOpen = group.classList.contains('open');
    document.querySelectorAll('#sum-quotes .quote-round-group').forEach((g) => {
      g.classList.remove('open');
      const hdr = g.querySelector('.quote-round-header');
      const tog = g.querySelector('.quote-round-toggle');
      if (hdr) hdr.setAttribute('aria-expanded', 'false');
      if (tog) tog.textContent = '▸ 展开本轮';
    });
    if (!wasOpen) {
      group.classList.add('open');
      roundBtn.setAttribute('aria-expanded', 'true');
      const tog = roundBtn.querySelector('.quote-round-toggle');
      if (tog) tog.textContent = '▾ 收起本轮';
    }
    return;
  }

  if (e.target.closest('.quote-fact-inline')) return;
  const card = e.target.closest('.quote-checkable');
  if (!card || !lastSummary) return;
  const idx = Number(card.dataset.qidx);
  const quote = (window.__lastSummaryQuotes || [])[idx];
  if (!quote) return;

  const wasSelected = card.classList.contains('selected');
  document.querySelectorAll('#sum-quotes .quote-checkable.selected').forEach((el) => {
    el.classList.remove('selected');
    const inlineBox = el.querySelector('.quote-fact-inline');
    if (inlineBox) inlineBox.classList.add('hidden');
    const hint = el.querySelector('.quote-check-hint');
    if (hint) hint.textContent = '核对';
  });
  if (wasSelected) return;

  card.classList.add('selected');
  const inlineBox = card.querySelector('.quote-fact-inline');
  if (inlineBox) {
    inlineBox.innerHTML = buildInlineFactCheckHtml(quote, lastSummary);
    inlineBox.classList.remove('hidden');
  }
  const hint = card.querySelector('.quote-check-hint');
  if (hint) hint.textContent = '收起';
});

els.btnElimGuess?.addEventListener('click', () => {
  audio.ensure();
  audio.playUiClick();
  send({ type: 'choose_post_elim', mode: 'guess' });
});
for (const btn of [els.btnElimReveal, els.btnGuessReveal, els.btnMeetReveal]) {
  btn?.addEventListener('click', () => {
    audio.ensure();
    audio.playUiClick();
    send({ type: 'choose_post_elim', mode: 'reveal' });
  });
}

els.btnCopyLink.addEventListener('click', async () => {
  const code = activeRoomCode || latestState?.roomCode || '';
  const inviteUrl = code
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`
    : window.location.origin + window.location.pathname;
  const ok = await copyTextToClipboard(inviteUrl);
  els.btnCopyLink.textContent = ok
    ? code
      ? `已复制 ${code} 的邀请链接`
      : '已复制链接'
    : inviteUrl;
  setTimeout(() => (els.btnCopyLink.textContent = '复制邀请链接'), 1800);
});

els.btnSumCopy?.addEventListener('click', async () => {
  if (!lastSummary) return;
  const report = formatBattleReport(lastSummary);
  const ok = await copyTextToClipboard(report);
  els.btnSumCopy.textContent = ok ? '已复制战报' : '复制失败';
  setTimeout(() => (els.btnSumCopy.textContent = '复制战报'), 1800);
});

if (els.coachNickname) {
  els.coachNickname.value = myNickname;
  const syncNick = (immediate = false) => {
    const next = els.coachNickname.value.trim().slice(0, 12);
    if (next !== myNickname) {
      myNickname = next;
      humanDirty = true;
    }
    if (immediate) flushHumanSync();
    else if (humanDirty) scheduleHumanSync(350);
  };
  els.coachNickname.addEventListener('input', () => syncNick(false));
  els.coachNickname.addEventListener('change', () => syncNick(true));
  els.coachNickname.addEventListener('blur', () => syncNick(true));
}

els.btnLeaveRoom?.addEventListener('click', () => {
  audio.ensure();
  leaveRoom();
});

els.btnCreateRoom?.addEventListener('click', async () => {
  audio.ensure();
  const idleLabel = els.btnCreateRoom.textContent;
  els.btnCreateRoom.disabled = true;
  els.btnCreateRoom.classList.add('is-loading');
  els.btnCreateRoom.textContent = '创建中…';
  showPortalError('');
  try {
    const res = await fetch('/api/rooms', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ isPublic: els.portalPublic ? els.portalPublic.checked : true })
    });
    const data = await res.json();
    if (data.ok && data.code) {
      connect(data.code);
    } else {
      showPortalError(data.error || '创建房间失败，请稍后重试。');
    }
  } catch {
    showPortalError('无法连接服务器，请检查网络或服务状态。');
  } finally {
    els.btnCreateRoom.disabled = false;
    els.btnCreateRoom.classList.remove('is-loading');
    els.btnCreateRoom.textContent = idleLabel;
  }
});

els.portalJoinForm?.addEventListener('submit', (e) => {
  e.preventDefault();
  audio.ensure();
  const code = normalizeRoomCode(els.portalRoomCode?.value || '');
  if (code.length < 4) {
    showPortalError('请输入完整的 6 位房间码。');
    return;
  }
  showPortalError('');
  connect(code);
});

els.btnRefreshRooms?.addEventListener('click', async () => {
  const btn = els.btnRefreshRooms;
  if (btn.classList.contains('is-loading')) return;
  btn.classList.add('is-loading');
  // Keep the spin visible for at least one turn so a fast LAN response still reads as "refreshed".
  await Promise.all([loadPublicRooms(), new Promise((r) => setTimeout(r, 600))]);
  btn.classList.remove('is-loading');
});

els.portalRoomList?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-join-code]');
  if (!btn) return;
  audio.ensure();
  showPortalError('');
  connect(btn.dataset.joinCode);
});

els.btnTts.innerHTML = uiIcon(audio.ttsEnabled ? 'speech' : 'speechOff');
els.btnMute.innerHTML = uiIcon(audio.muted ? 'mute' : 'sound');
els.btnLobby.innerHTML = uiIcon('home');
if (els.btnHudDetail) els.btnHudDetail.innerHTML = uiIcon('list');
hydrateStaticIcons();

els.btnTts.addEventListener('click', () => {
  audio.ttsEnabled = !audio.ttsEnabled;
  if (!audio.ttsEnabled) audio.stopSpeech();
  els.btnTts.innerHTML = uiIcon(audio.ttsEnabled ? 'speech' : 'speechOff');
});

els.lobbyChatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = els.lobbyChatInput.value.trim();
  if (txt) {
    send({ type: 'lobby_chat', text: txt });
    els.lobbyChatInput.value = '';
  }
});

els.btnReady.addEventListener('click', () => {
  audio.ensure();
  flushHumanSync();
  send({ type: 'toggle_ready' });
});
els.btnStart.addEventListener('click', () => {
  audio.ensure();
  flushHumanSync();
  syncLobbyRules();
  send({ type: 'start_match' });
});
els.btnLobby.addEventListener('click', () => send({ type: 'return_lobby' }));
els.btnMeetLobby?.addEventListener('click', () => send({ type: 'return_lobby' }));
els.btnSumLobby.addEventListener('click', () => send({ type: 'return_lobby' }));
els.btnSumRematch.addEventListener('click', () => send({ type: 'start_match' }));
els.btnMute.addEventListener('click', () => {
  audio.muted = !audio.muted;
  if (audio.muted) audio.stopSpeech();
  els.btnMute.innerHTML = uiIcon(audio.muted ? 'mute' : 'sound');
});

// Coach 1-Time Whisper Submit (Both Roam & Meeting) + 1-Tap Mobile Quick Chips
for (const row of document.querySelectorAll('.whisper-quick-row')) {
  row.addEventListener('click', (e) => {
    const btn = e.target.closest('.quick-chip');
    if (!btn) return;
    const phrase = btn.dataset.whisper || '';
    const input = row.dataset.target === 'meet' ? els.meetWhisperInput : els.roamWhisperInput;
    if (!input || input.disabled || !phrase) return;
    input.value = phrase;
    input.focus();
    const actionName = row.dataset.target === 'meet' ? '传话' : '发送';
    showToast(`已填入指令，点「${actionName}」即可下达`, 1600);
  });
}
els.roamWhisperForm.addEventListener('submit', (e) => {
  e.preventDefault();
  submitCoachWhisper(els.roamWhisperInput);
});
els.meetWhisperForm.addEventListener('submit', (e) => {
  e.preventDefault();
  submitCoachWhisper(els.meetWhisperInput);
});
els.ghostChatForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const txt = els.ghostChatInput.value.trim();
  if (txt) {
    send({ type: 'ghost_chat', text: txt });
    els.ghostChatInput.value = '';
  }
});

// God-view pan & zoom (keyboard/wheel on desktop + 1-finger pan / 2-finger pinch on touch devices)
const isTouchDevice = window.matchMedia?.('(pointer: coarse)').matches;
if (els.godHint) {
  els.godHint.textContent = isTouchDevice
    ? '幽灵观战视角 · 单指拖动平移 · 双指捏合缩放'
    : '幽灵观战视角 · WASD / 拖动平移 · 滚轮缩放';
}

window.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
  keys.add(e.code);
});
window.addEventListener('keyup', (e) => keys.delete(e.code));
window.addEventListener(
  'wheel',
  (e) => {
    if (latestState?.omniscient && latestState.phase === 'roam') {
      const dy = Number(e.deltaY);
      if (!Number.isFinite(dy) || dy === 0) return;
      const cur = Number.isFinite(renderer.specZoom) ? renderer.specZoom : 0.65;
      renderer.specZoom = Math.max(0.38, Math.min(1.15, cur - Math.sign(dy) * 0.06));
    }
  },
  { passive: true }
);

const gameCanvas = renderer.canvas;
const activePointers = new Map();
let lastPinchDist = 0;

function clampSpecCamera() {
  const sx = Number.isFinite(renderer.specX) ? renderer.specX : 1300;
  const sy = Number.isFinite(renderer.specY) ? renderer.specY : 930;
  const sz = Number.isFinite(renderer.specZoom) ? renderer.specZoom : 0.65;
  renderer.specX = Math.max(200, Math.min(2400, sx));
  renderer.specY = Math.max(200, Math.min(1660, sy));
  renderer.specZoom = Math.max(0.38, Math.min(1.15, sz));
}

function getPinchDistance() {
  const pts = [...activePointers.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
}

let specMode = 'director'; // 'director' | 'free' | 'single' | 'pair'
let specFollowIds = [];
let specSplitDismissed = false;
let lastSpecPillsKey = '';
let directorArc = { kind: '', ids: [], label: '', lockedUntil: 0 };

function setSpectatorMode(nextMode) {
  specMode = nextMode;
  specSplitDismissed = false;
  els.spectatorBar?.querySelectorAll('.spec-mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.specMode === specMode);
  });
  els.godHint?.classList.add('hidden');
  if (specMode !== 'pair') els.specSplitPrompt?.classList.add('hidden');
  if (latestState) renderSpectatorSeatPills(latestState);
}

function renderSpectatorSeatPills(state) {
  if (!els.specSeatPills) return;
  const players = state.players || [];
  const key = `${specMode}|${specFollowIds.join(',')}|${players.map((p) => `${p.id}:${p.alive ? 1 : 0}:${p.roleName}`).join(',')}`;
  if (key === lastSpecPillsKey) return;
  lastSpecPillsKey = key;
  els.specSeatPills.innerHTML = players
    .map((p) => {
      const sel = specFollowIds.includes(p.id);
      return `<button type="button" class="spec-seat-pill ${sel ? 'selected' : ''} ${p.alive ? '' : 'dead'}" data-spec-pid="${esc(
        p.id
      )}" style="border-left:2.5px solid ${readableColor(p.color)}">${esc(p.name)}·${esc(p.roleName)}</button>`;
    })
    .join('');
}

function pickDirectorArc(state, now) {
  const players = (state.players || []).filter((p) => p.alive && p.x > -1000);
  if (!players.length) return null;

  // Keep current arc while still valid & within sticky lock window so viewers finish watching a story beat!
  if (directorArc.ids.length && now < directorArc.lockedUntil) {
    const stillAlive = directorArc.ids.filter((id) => players.some((p) => p.id === id));
    if (stillAlive.length) {
      if (directorArc.kind === 'morph') {
        const m = players.find((p) => p.id === stillAlive[0]);
        if (m?.morphedAs) return { ...directorArc, ids: stillAlive };
      } else if (directorArc.kind === 'commitment') {
        const active = (state.activeCommitments || []).find(
          (c) => c.requesterId === directorArc.ids[0] && c.keeperId === directorArc.ids[1]
        );
        if (active) return { ...directorArc, ids: stillAlive };
      } else {
        return { ...directorArc, ids: stillAlive };
      }
    }
  }

  // 1. Morphling currently disguised -> follow its framing arc!
  const morphed = players.find((p) => p.morphedAs);
  if (morphed) {
    return {
      kind: 'morph',
      ids: [morphed.id],
      label: `跟拍 ${morphed.name}（伪装成 ${morphed.morphedAs}）`,
      lockedUntil: now + 11000
    };
  }
  // 2. Active verifiable commitment pair -> watch whether keeper stays faithful!
  const commit = (state.activeCommitments || [])[0];
  if (commit && players.some((p) => p.id === commit.requesterId) && players.some((p) => p.id === commit.keeperId)) {
    return {
      kind: 'commitment',
      ids: [commit.requesterId, commit.keeperId],
      label: `跟拍 ${commit.requesterName}×${commit.keeperName}（${commit.kindLabel}）`,
      lockedUntil: now + 9000
    };
  }
  // 3. Ticking bomb hot-potato
  const bomber = players.find((p) => p.bombLeftSec > 0);
  if (bomber) {
    return {
      kind: 'bomb',
      ids: [bomber.id],
      label: `跟拍 ${bomber.name}（定时炸弹 ${bomber.bombLeftSec}s）`,
      lockedUntil: now + 8000
    };
  }
  // 4. Pelican carrying someone in belly
  const peli = players.find((p) => p.swallowedCount > 0);
  if (peli) {
    return {
      kind: 'pelican',
      ids: [peli.id],
      label: `跟拍 ${peli.name}（鹈鹕腹中 ${peli.swallowedCount} 人）`,
      lockedUntil: now + 8500
    };
  }
  // 5. Latest roam chat interaction pair
  const chat = (state.roamChats || []).at(-1);
  if (chat) {
    const a = players.find((p) => p.id === chat.speakerId);
    const b = players.find((p) => p.id === chat.targetId);
    if (a && b) {
      return {
        kind: 'chat',
        ids: [a.id, b.id],
        label: `跟拍 ${a.name}×${b.name}（${chat.roomName}对话）`,
        lockedUntil: now + 7000
      };
    }
  }
  // 6. Duck / Pelican predator stalking nearest prey
  const predator = players.find((p) => isDuckRole(p.roleId) || p.roleId === 'pelican') || players[0];
  return {
    kind: 'stalk',
    ids: [predator.id],
    label: `跟拍 ${predator.name}（${predator.roomName || '庄园巡查'}）`,
    lockedUntil: now + 7000
  };
}

function stepSpectatorCamera(state, now) {
  if (!state || state.phase !== 'roam' || state.viewerMode !== 'spectator') return;
  if (specMode === 'free') {
    if (els.specDirectorStatus) {
      els.specDirectorStatus.textContent = isTouchDevice ? '自由镜头 · 拖动平移 · 双指缩放' : '自由镜头 · WASD/拖动平移 · 滚轮缩放';
    }
    els.specSplitPrompt?.classList.add('hidden');
    return;
  }

  let targetIds = specFollowIds;
  let statusTxt = '';
  if (specMode === 'director') {
    const arc = pickDirectorArc(state, now);
    if (arc) {
      directorArc = arc;
      targetIds = arc.ids;
      statusTxt = arc.label;
    }
  } else if (specMode === 'single') {
    const p = state.players.find((pl) => pl.id === specFollowIds[0] && pl.x > -1000);
    statusTxt = p ? `锁定 ${p.name}（${p.roomName || '庄园'}）` : '点下方座号锁定角色';
  } else if (specMode === 'pair') {
    const a = state.players.find((pl) => pl.id === specFollowIds[0] && pl.x > -1000);
    const b = state.players.find((pl) => pl.id === specFollowIds[1] && pl.x > -1000);
    statusTxt =
      a && b ? `双人追戏：${a.name} × ${b.name}` : a ? `已选 ${a.name}，再点 1 人组双人追戏` : '点下方选 2 人追戏';
  }
  if (els.specDirectorStatus) els.specDirectorStatus.textContent = statusTxt;

  const tracked = targetIds
    .map((id) => state.players.find((p) => p.id === id && p.x > -1000))
    .filter(Boolean);
  if (!tracked.length) return;

  const tx = Number(tracked[0].x);
  const ty = Number(tracked[0].y);
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return;
  let cx = tx;
  let cy = ty;
  let targetZoom = 0.82;
  if (tracked.length >= 2) {
    const [a, b] = tracked;
    if (Number.isFinite(a.x) && Number.isFinite(a.y) && Number.isFinite(b.x) && Number.isFinite(b.y)) {
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      cx = (a.x + b.x) / 2;
      cy = (a.y + b.y) / 2;
      targetZoom = Math.max(0.44, Math.min(0.84, 520 / Math.max(260, d + 180)));
      if (specMode === 'pair' && d > 680 && !specSplitDismissed) {
        els.specSplitPrompt?.classList.remove('hidden');
        if (els.specSplitText) els.specSplitText.textContent = `${a.name} 与 ${b.name} 分开了`;
        if (els.btnSplitA) {
          els.btnSplitA.textContent = `跟 ${a.name}`;
          els.btnSplitA.dataset.pid = a.id;
        }
        if (els.btnSplitB) {
          els.btnSplitB.textContent = `跟 ${b.name}`;
          els.btnSplitB.dataset.pid = b.id;
        }
      } else if (specMode === 'pair' && d <= 580) {
        specSplitDismissed = false;
        els.specSplitPrompt?.classList.add('hidden');
      }
    }
  } else {
    els.specSplitPrompt?.classList.add('hidden');
  }

  clampSpecCamera();
  renderer.specX += (cx - renderer.specX) * 0.1;
  renderer.specY += (cy - renderer.specY) * 0.1;
  renderer.specZoom += (targetZoom - renderer.specZoom) * 0.08;
  clampSpecCamera();
}

els.spectatorBar?.addEventListener('click', (e) => {
  const modeBtn = e.target.closest('.spec-mode-btn');
  if (modeBtn) {
    audio.ensure();
    audio.playUiClick();
    const m = modeBtn.dataset.specMode || 'director';
    if (m === 'single' && !specFollowIds.length && latestState?.players?.length) {
      const firstAlive = latestState.players.find((p) => p.alive) || latestState.players[0];
      specFollowIds = [firstAlive.id];
    }
    setSpectatorMode(m);
    return;
  }
  const seatBtn = e.target.closest('.spec-seat-pill');
  if (seatBtn) {
    const pid = seatBtn.dataset.specPid;
    if (!pid) return;
    audio.ensure();
    audio.playUiClick();
    if (specMode === 'pair') {
      if (specFollowIds.includes(pid)) {
        specFollowIds = specFollowIds.filter((id) => id !== pid);
      } else {
        specFollowIds = [...specFollowIds.slice(-1), pid];
      }
      specSplitDismissed = false;
      setSpectatorMode('pair');
    } else {
      specFollowIds = [pid];
      setSpectatorMode('single');
    }
  }
});
for (const btn of [els.btnSplitA, els.btnSplitB]) {
  btn?.addEventListener('click', () => {
    const pid = btn.dataset.pid;
    if (!pid) return;
    specFollowIds = [pid];
    setSpectatorMode('single');
  });
}
els.btnSplitBoth?.addEventListener('click', () => {
  specSplitDismissed = true;
  els.specSplitPrompt?.classList.add('hidden');
});

gameCanvas.addEventListener('pointerdown', (e) => {
  if (!latestState?.omniscient || latestState.phase !== 'roam') return;
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  lastPinchDist = getPinchDistance();
  gameCanvas.setPointerCapture?.(e.pointerId);
});

gameCanvas.addEventListener('pointermove', (e) => {
  if (!activePointers.has(e.pointerId)) return;
  const prev = activePointers.get(e.pointerId);
  activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (!latestState?.omniscient || latestState.phase !== 'roam') return;

  if (activePointers.size >= 2) {
    const dist = getPinchDistance();
    if (Number.isFinite(dist) && lastPinchDist > 0 && dist > 0) {
      const cur = Number.isFinite(renderer.specZoom) ? renderer.specZoom : 0.65;
      renderer.specZoom = Math.max(0.38, Math.min(1.15, cur * (dist / lastPinchDist)));
    }
    lastPinchDist = Number.isFinite(dist) ? dist : 0;
    return;
  }
  const dx = e.clientX - prev.x;
  const dy = e.clientY - prev.y;
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) return;
  if (Math.hypot(dx, dy) > 4 && specMode !== 'free') {
    setSpectatorMode('free');
  }
  clampSpecCamera();
  const scale = Math.max(0.35, renderer.specZoom || 0.5);
  renderer.specX -= dx / scale;
  renderer.specY -= dy / scale;
  clampSpecCamera();
});

function releasePointer(e) {
  activePointers.delete(e.pointerId);
  lastPinchDist = getPinchDistance();
}
gameCanvas.addEventListener('pointerup', releasePointer);
gameCanvas.addEventListener('pointercancel', releasePointer);

setInterval(() => {
  if (!latestState) return;
  if (latestState.phase === 'roam' && latestState.omniscient) {
    const mx = (keys.has('KeyD') || keys.has('ArrowRight') ? 1 : 0) - (keys.has('KeyA') || keys.has('ArrowLeft') ? 1 : 0);
    const my = (keys.has('KeyS') || keys.has('ArrowDown') ? 1 : 0) - (keys.has('KeyW') || keys.has('ArrowUp') ? 1 : 0);
    if ((mx !== 0 || my !== 0) && specMode !== 'free') {
      setSpectatorMode('free');
    }
    renderer.specX += mx * 16;
    renderer.specY += my * 16;
    clampSpecCamera();
  }
}, 33);

function loop(now) {
  requestAnimationFrame(loop);
  if (document.hidden) return;
  const phase = latestState?.phase;
  if (phase === 'discuss' || phase === 'vote' || phase === 'eject' || phase === 'ended') {
    return;
  }
  if (phase === 'roam') {
    stepSpectatorCamera(latestState, now);
  }
  renderer.render(latestState, now);
}

const initialRoom = normalizeRoomCode(new URLSearchParams(window.location.search).get('room') || '');
renderPortalCast();
if (initialRoom) {
  connect(initialRoom);
} else {
  showPortal();
}
requestAnimationFrame(loop);
