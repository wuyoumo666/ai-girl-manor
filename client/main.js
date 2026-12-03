import {
  createDefaultEnabledRoles,
  isDuckRole,
  KILL_SOUND_RANGE,
  LOBBY_PRESETS,
  MODEL_TEST_TIMEOUT_MS,
  PERSONA_PRESETS,
  PLAYER_COLORS,
  SPECIAL_ROLE_IDS
} from '../shared/protocol.js';
import { getBigPortraitUrl, getCharacterUrl, getSkinByColor } from './assets.js';
import { ManorAudio } from './audio.js';
import { ManorRenderer2D } from './renderer2d.js';

const STORAGE_LLM = 'manor_goose_duck_my_llm_v2';
const STORAGE_SESSION_KEY = 'manor_goose_duck_session_key_v1';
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
  roamWhisperInput: document.getElementById('roam-whisper-input'),
  roamWhisperBtn: document.getElementById('roam-whisper-btn'),
  godHint: document.getElementById('god-hint'),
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
  transcriptList: document.getElementById('transcript-list'),
  liveSpeechBox: document.getElementById('live-speech-box'),
  meetWhisperWrap: document.getElementById('meet-whisper-wrap'),
  meetPushHint: document.getElementById('meet-push-hint'),
  meetWhisperBadge: document.getElementById('meet-whisper-badge'),
  meetWhisperAck: document.getElementById('meet-whisper-ack'),
  meetWhisperForm: document.getElementById('meet-whisper-form'),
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
  reply: '↩️回应'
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
let lastSuspectGridKey = '';
let lastEjectKey = '';
let lastMyTasksKey = '';
let lastSkillPillsKey = '';
let lastHumansOnlineKey = '';
let lastLobbyChatKey = '';
let lastRoamChatKey = '';
let lastGhostChatKey = '';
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
  good: { cls: 'good', txt: '🟢好' },
  sus: { cls: 'sus', txt: '🟡疑' },
  wolf: { cls: 'wolf', txt: '🔴狼' }
};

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
    const sessKey = sessionStorage.getItem(STORAGE_SESSION_KEY);
    if (sessKey) base.apiKey = sessKey;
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
  { id: 'sheriff', label: '⭐ 警长', faction: 'goose' },
  { id: 'detective', label: '🔍 侦探', faction: 'goose' },
  { id: 'canadian', label: '🍁 加拿大', faction: 'goose' },
  { id: 'morphling', label: '🎭 变形鸭', faction: 'duck' },
  { id: 'demolitionist', label: '💣 炸弹王', faction: 'duck' },
  { id: 'pelican', label: '🦅 鹈鹕', faction: 'neutral' },
  { id: 'dodo', label: '🤡 呆呆鸟', faction: 'neutral' }
];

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
        }>${p.label}</button>`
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

function renderColorPicker() {
  const skin = getSkinByColor(myColor);
  if (els.avatarPreviewImg) els.avatarPreviewImg.src = getBigPortraitUrl(myColor);
  if (els.avatarPreviewName) els.avatarPreviewName.textContent = skin.name;
  if (els.avatarPreviewTag) els.avatarPreviewTag.textContent = skin.tag || '';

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
      `<button type="button" class="preset-btn ${myPersona === p.style ? 'active' : ''}" data-style="${esc(p.style)}">${p.label}</button>`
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
        '<div class="portal-empty">暂无公开房间，点左侧「创建新房间」开一局，再把链接发给朋友吧！</div>';
      return;
    }
    els.portalRoomList.innerHTML = rooms
      .map((r) => {
        const statusTxt = r.phase === 'lobby' ? '⏳ 等待开局' : '🎮 对局中';
        return `<div class="room-row-card">
          <div class="room-row-meta">
            <div class="room-row-title">
              <span class="room-code-tag">${esc(r.code)}</span>
              <strong>${esc(r.hostName)} 的房间</strong>
            </div>
            <div class="room-row-sub">${statusTxt} · 真人 ${r.humansCount}/${r.totalPlayers} · ${r.duckCount}只坏鸭${r.enableSpecialRoles ? ' · 9职业' : ''}</div>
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
  els.lobby.classList.remove('hidden');
  if (els.lobbyRoomCode) els.lobbyRoomCode.textContent = `房间码：${code}`;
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
        if (els.lobbyRoomCode) els.lobbyRoomCode.textContent = `房间码：${msg.roomCode}`;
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
    lastSuspectGridKey = '';
    lastEjectKey = '';
    spokenIds.clear();
    els.transcriptList.innerHTML = '';
    els.liveSpeechBox.classList.add('hidden');
    els.alertIcon.textContent = ev.reason === 'body' ? '⚡' : '🔔';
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
  }
}

function updateLobbyUI(state) {
  const isHost = Boolean(state.isHost);
  const meHuman = state.humans.find((h) => h.id === state.selfId);

  if (els.lobbyRoomCode && state.roomCode) {
    els.lobbyRoomCode.textContent = `房间码：${state.roomCode}`;
  }
  els.hostRoleBadge.textContent = isHost ? '👑 你是房主（可调局数并开局）' : '🎧 联机教练（等待房主开局）';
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
      ? `开始 AI 娘对决（就绪 ${readyCount}/${readyGuests.length}）`
      : mySpectator
        ? '👁️ 开启纯 AI 娘观战局'
        : '开始 AI 娘对决';
  } else if (meHuman) {
    els.btnReady.disabled = Boolean(meHuman.spectator);
    els.btnReady.textContent = meHuman.spectator
      ? '👁️ 纯观战席（开局自动进上帝视角）'
      : meHuman.ready
        ? '✅ 已准备就绪（等待房主开局）'
        : '✋ 点击准备就绪';
    els.btnReady.classList.toggle('ready-on', Boolean(meHuman.ready && !meHuman.spectator));
  }

  const seatedCount = state.humans.filter((h) => !h.spectator).length;
  const specCount = state.humans.length - seatedCount;
  const humansKey =
    `${isHost}|` +
    state.humans
      .map((h) => `${h.id}:${h.name}:${h.color}:${h.hat}:${h.isHost}:${h.ready}:${h.spectator}:${h.llmLabel}`)
      .join('|');
  if (humansKey !== lastHumansOnlineKey) {
    lastHumansOnlineKey = humansKey;
    els.humansOnline.innerHTML =
      `<div style="font-size:11px;color:#a8a29e;margin-bottom:5px">在线真人 (${seatedCount} 教练${specCount ? ` / ${specCount} 观战` : ''}) · 空余席位由系统 AI 自动补满：</div>` +
      `<div class="human-chips">` +
      state.humans
        .map((h) => {
          const roleTag = h.isHost
            ? '<span class="chip-tag host">👑 房主</span>'
            : h.spectator
              ? ''
              : h.ready
                ? '<span class="chip-tag ok">✅ 就绪</span>'
                : '<span class="chip-tag wait">⏳ 未准备</span>';
          const specTag = h.spectator ? '<span class="chip-tag spec">👁️ 观战</span>' : '';
          const kickBtn =
            isHost && !h.isHost
              ? `<button type="button" class="chip-kick-btn" data-kick-id="${esc(h.id)}" title="将 ${esc(h.name)} 移出房间">✕</button>`
              : '';
          return `<span class="human-chip">
          <img class="mini-avatar" src="${getCharacterUrl(h.color)}" alt="" style="border-color:${h.color}" />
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
              `<div class="chat-line"><strong style="color:${c.color}">${esc(c.name)}</strong>：${esc(c.text)}</div>`
          )
          .join('')
      : '<div class="chat-empty">💬 进房的教练们可以在这里打招呼、晒自己的模型再开局！</div>';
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

  if (state.phase === 'lobby') {
    if (suspectNotes.size) suspectNotes.clear();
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
    if (state.summary.endedAt !== lastSummaryAt) {
      lastSummaryAt = state.summary.endedAt;
      suspectNotes.clear();
      renderSummary(state.summary);
    }
  }
}

function renderAlertReporter(m) {
  const key = `${m?.reporterId || ''}|${m?.reporterColor || ''}`;
  if (key === lastAlertKey) return;
  lastAlertKey = key;
  const show = Boolean(m?.reporterColor);
  els.alertReporter.classList.toggle('hidden', !show);
  if (show) {
    els.alertReporter.src = getBigPortraitUrl(m.reporterColor);
    els.alertReporter.style.borderColor = m.reporterColor;
  }
}

function voterFaces(breakdown, targetId) {
  return breakdown
    .filter((b) => b.targetId === targetId)
    .map(
      (b) =>
        `<img class="voter-face" src="${getCharacterUrl(b.voterColor)}" alt="" title="${esc(b.voterName)}" style="border-color:${b.voterColor}" />`
    )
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
  els.ejectIcon.textContent = r.roleId === 'dodo' ? '🤡' : r.ejected ? '🚪' : '⚖️';
  els.ejectTitle.textContent = r.title || '';
  els.ejectSub.textContent = r.subtitle || '';
  els.ejectVotes.innerHTML = totals
    .map((v) => {
      const faces = voterFaces(breakdown, v.targetId);
      return `<div class="vote-chip"><strong style="color:${v.targetColor}">${esc(v.targetName)}</strong><span class="vote-count">${v.count} 票</span>${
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
    const roamLabel = used ? '✅ 行动密令已下 · 开会再发1条' : `🎧 行动密令 (${left}/${per})`;
    const roamAck = sent?.scope === 'roam' ? `${sent.ack || '已执行'}（“${sent.text}”）` : '';
    els.btnWhisperToggle.textContent = roamLabel;
    els.btnWhisperToggle.classList.toggle('used', used);
    els.whisperBadge.textContent = roamLabel;
    els.whisperBadge.classList.toggle('used', used);
    els.whisperAck.textContent = roamAck;
    els.roamWhisperForm.classList.toggle('hidden', used);
    els.whisperPopover.classList.toggle('hidden', !whisperOpen);
  }

  // Meeting whisper bar (independent 1/1 refresh every meeting!)
  els.meetWhisperWrap.classList.toggle('hidden', !canShow);
  if (canShow && isMeet) {
    const meetLabel = used ? '✅ 圆桌密令已传达 · 下轮刷新' : `🎧 圆桌密令 (${left}/${per})`;
    const meetAck =
      sent?.scope === 'meeting'
        ? `${sent.ack || '已传达'}（“${sent.text}”）`
        : sent
          ? `跑图密令：“${sent.text}”`
          : '';
    els.meetWhisperBadge.textContent = used ? meetLabel
      : phase === 'vote' ? '讨论已结束 · 本轮密令已截止' : `${meetLabel} · 定票前可传话`;
    els.meetWhisperBadge.classList.toggle('used', used);
    els.meetWhisperAck.textContent = meetAck;
    els.meetWhisperForm.classList.toggle('hidden', used || phase === 'vote');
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
    const ico = bomber ? '💣' : me.roleId === 'sheriff' ? '⭐' : '🔪';
    orbs.push(cdOrb(ico, me.killCd, '就绪', bomber ? ORB_PHRASE.bomb : ORB_PHRASE.kill));
  }
  if (me.roleId === 'morphling') {
    const remembered = me.morphRememberedNames || [];
    if (me.morphedAs) {
      orbs.push({ ico: '🎭', txt: `${me.morphedLeftSec}s`, cls: 'active', phrase: ORB_PHRASE.morph });
    } else if (!remembered.length && !me.morphSampleName) {
      orbs.push({ ico: '🧠', txt: '记样貌', cls: 'cooling', phrase: ORB_PHRASE.morph, extraTip: '靠近好人待约2.5秒记住样貌（可记多人）' });
    } else {
      const label = remembered.length > 1 ? `记${remembered.length}人` : remembered[0] || me.morphSampleName;
      const listTxt = remembered.length ? remembered.join('、') : me.morphSampleName;
      orbs.push({
        ...cdOrb('🎭', me.morphCd, label, ORB_PHRASE.morph),
        extraTip: `已记样貌：${listTxt}（可发密令指定「变形成某号」）`
      });
    }
  }
  if (me.roleId === 'detective') {
    orbs.push(
      me.inspectedThisRound
        ? { ico: '🔍', txt: '已验', cls: 'cooling', phrase: ORB_PHRASE.inspect }
        : cdOrb('🔍', me.inspectCd, '查验', ORB_PHRASE.inspect)
    );
  }
  if (me.roleId === 'pelican') {
    orbs.push(cdOrb('🦅', me.eatCd, '吞噬', ORB_PHRASE.swallow));
    if (me.swallowedCount > 0) orbs.push({ ico: '🫄', txt: `${me.swallowedCount}人`, cls: 'active' });
  }
  if (isDuckRole(me.roleId)) {
    orbs.push(cdOrb('⚡', me.sabotageCd, '停电', ORB_PHRASE.lights));
    orbs.push(cdOrb('🚪', me.doorLockCd, '锁门', ORB_PHRASE.door));
  } else if (me.roleId !== 'pelican' && me.roleId !== 'dodo') {
    orbs.push({ ico: '📋', txt: '做任务', cls: 'cooling', phrase: ORB_PHRASE.tasks });
  }
  orbs.push({ ico: '🔔', txt: `×${me.meetingsLeft ?? 0}`, cls: 'cooling', phrase: ORB_PHRASE.bell });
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
      return `<div class="skill-orb ${o.cls} ${click ? 'clickable' : 'locked'}" ${attrs} title="${esc(tip)}"><span class="orb-ico">${o.ico}</span><span class="orb-txt">${esc(o.txt)}</span></div>`;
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

function updateRoamHud(state) {
  const pct = Math.round(state.taskRatio * 100);
  els.hudTaskPct.textContent = `${pct}%`;
  els.hudTaskFill.style.width = `${pct}%`;
  els.lightsBanner.classList.toggle('hidden', !state.lightsOut);
  if (els.duelBanner) els.duelBanner.classList.toggle('hidden', !state.finalDuel);
  els.btnLobby.classList.toggle('hidden', !state.isHost);

  const me = state.me;
  const selfEntity = state.players.find((p) => p.id === state.selfId);
  els.godHint.classList.toggle('hidden', !state.omniscient);
  updateWhisperWidgets(me);

  const chats = state.roamChats || [];
  els.roamChatFeed.classList.toggle('hidden', chats.length === 0);
  const rcKey = chats.map((c) => c.id).join(',');
  if (rcKey !== lastRoamChatKey) {
    lastRoamChatKey = rcKey;
    els.roamChatFeed.innerHTML = chats
      .map(
        (c) =>
          `<div class="roam-chat-item ${c.replyToId ? 'is-reply' : ''}" style="border-left-color:${c.color}">${
            ROAM_INTENT_TAG[c.intent] ? `<span class="roam-intent-tag">${ROAM_INTENT_TAG[c.intent]}</span>` : ''
          }<strong style="color:${c.color}">${esc(
            c.speakerName
          )}</strong>${
            c.targetName ? `<span class="roam-chat-arrow"> → ${esc(c.targetName)}</span>` : ''
          }<span class="roam-chat-room">[${esc(c.roomName)}]</span>：${esc(c.text)}</div>`
      )
      .join('');
  }

  if (me) {
    if (els.hudAvatarImg && selfEntity) {
      els.hudAvatarImg.src = getCharacterUrl(selfEntity.color);
      els.hudAvatarImg.style.borderColor = me.roleColor;
    }
    els.hudRoleName.textContent = me.alive
      ? `${me.name} · ${me.roleName}`
      : `${me.name} · ${me.roleName} 👻`;
    els.hudRoleName.style.color = me.roleColor;
    els.hudRoomName.textContent = selfEntity?.roomName || '宴会厅';
    els.hudRoomName.classList.toggle('hidden', !me.alive);
    els.bombBanner.classList.toggle('hidden', !(me.alive && me.bombLeftSec > 0));
    if (me.alive && me.bombLeftSec > 0) {
      els.bombBanner.textContent = `💣 身上绑着定时炸弹（${me.bombLeftSec}s）！AI 正狂奔传弹！`;
    }
    els.bellyBanner.classList.toggle('hidden', !(me.alive && me.swallowedBy));
    if (me.alive && me.swallowedBy) {
      els.bellyBanner.textContent = `🦅 被鹈鹕（${me.swallowedByName || ''}）吞进肚中！杀掉它就能复活！`;
    }

    // Mobile-style circular skill orbs (bottom-right) — clickable order shortcuts
    renderSkillOrbs(me, state.phase);
    maybeShowCoachHint(me);

    els.hudAiStatus.textContent = me.alive
      ? me.swallowedBy
        ? `🦅 困在鹈鹕（${me.swallowedByName || ''}）肚中，等待救援…`
        : me.statusText || '🧭 AI 正在自主探索庄园…'
      : '👻 你的 AI 已遇害，现在可以自由平移全图吃瓜！';
    els.hudAiThought.textContent = me.thought ? me.thought : '💭 正在观察周围动静…';
    els.hudAiPlaybook.textContent = me.playbookHint ? `🎭 ${me.playbookHint}` : '';

    const myTasksKey = me.tasks.map((t) => `${t.id}:${t.done ? 1 : 0}`).join(',');
    if (myTasksKey !== lastMyTasksKey) {
      lastMyTasksKey = myTasksKey;
      els.hudMyTasks.innerHTML = me.tasks
        .map(
          (t) =>
            `<div class="task-row ${t.done ? 'done' : ''}">${t.done ? '✓' : t.icon} ${t.roomName} · ${t.label}</div>`
        )
        .join('');
    }
  } else {
    els.bombBanner.classList.add('hidden');
    els.bellyBanner.classList.add('hidden');
    els.hudSkillPills.innerHTML = '';
    lastSkillPillsKey = '';
    els.hudRoleName.textContent = '👁️ 上帝吃瓜模式';
    els.hudRoleName.style.color = '#fcd34d';
    els.hudRoomName.textContent = '全庄园无迷雾';
    els.hudAiStatus.textContent = '全员身份透明可见，安心围观各位教练的 AI 互飙演技！';
    els.hudAiThought.textContent = '';
    els.hudMyTasks.innerHTML = '';
  }
}

function updateMeetingUI(state) {
  const m = state.meeting;
  const isVote = state.phase === 'vote';
  els.meetTitle.textContent = m.reason === 'body' ? '⚡ 断电倒地案 · 圆桌对质' : '🔔 庄园紧急会议';
  els.meetSub.textContent =
    m.reason === 'body'
      ? `报警人：${m.reporterName} · 被害者：${m.victimName} · 地点：${m.location}`
      : `发起人：${m.reporterName}`;

  els.meetPhasePill.textContent = isVote
    ? m.votingBusy
      ? `⚡ 全员 AI 并行定票中（剩 ${m.timeLeft}s）`
      : `🗳️ AI 陆续落票中（剩 ${m.timeLeft}s）`
    : '🎙️ AI 轮流辩论中';

  const curSpeaker = state.players.find((p) => p.id === m.currentSpeakerId);
  if (isVote) {
    els.speakerBanner.textContent = m.votingBusy
      ? '⚡ 全部 AI 发言完毕！正在综合全场证据并行定票…'
      : '🗳️ 各位 AI 选手正在陆续落票，全员落票后立即公布放逐结果！';
  } else if (curSpeaker) {
    els.speakerBanner.textContent = `🎙️ 正在聆听【${curSpeaker.name}】发言${
      m.liveSpeech ? '（实时流式输出中…）' : '…'
    }`;
  }

  updateWhisperWidgets(state.me, state.phase);

  const aliveCount = state.players.filter((p) => p.alive).length;
  if (els.tableCenterPlaque) {
    els.tableCenterPlaque.textContent = isVote
      ? `🗳️ 落票 ${m.votedIds.length}/${aliveCount}`
      : curSpeaker
        ? `🎙️ ${curSpeaker.name} 发言中`
        : '🔔 圆桌对质';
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
    els.suspectGrid.innerHTML = state.players
      .map((p, idx) => {
        const ang = -Math.PI / 2 + (idx / total) * Math.PI * 2;
        const lx = (50 + Math.cos(ang) * 38).toFixed(1);
        const ly = (50 + Math.sin(ang) * 36).toFixed(1);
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
        const corner = !p.alive
          ? '☠️'
          : isSpeaking
            ? '🎙️'
            : voted
              ? '🗳️✓'
              : p.id === m.reporterId
                ? '📣'
                : isMine
                  ? '🎧'
                  : '';
        const note = NOTE_META[suspectNotes.get(p.name) || ''];
        const showPush = canPushOrder && p.alive && !isMine;
        return `
        <div class="${cls}" style="left:${lx}%;top:${ly}%" data-seat-name="${esc(p.name)}" title="点击切换个人嫌疑标记（好/疑/狼）">
          <div class="seat-avatar-wrap">
            <img class="seat-avatar" src="${getCharacterUrl(p.color)}" alt="" style="border-color:${p.color}" />
            ${corner ? `<span class="seat-corner-badge">${corner}</span>` : ''}
            ${showPush ? `<button type="button" class="seat-push-btn" data-push-name="${esc(p.name)}" title="填入拉票密令：把票投给${esc(p.name)}">🎯</button>` : ''}
          </div>
          <div class="seat-label"><span style="color:${p.color}">${esc(p.name)}</span>${roleBadge}</div>
          ${!isMine ? `<span class="seat-note-chip ${note.cls}">${note.txt}</span>` : '<span class="seat-note-chip good">我的AI</span>'}
        </div>`;
      })
      .join('');
  }

  const tKey = m.transcript.map((t) => t.id).join(',');
  if (tKey !== lastTranscriptKey) {
    lastTranscriptKey = tKey;
    els.transcriptList.innerHTML = m.transcript
      .map((t) => {
        const speedTag =
          t.source === 'llm' && t.latencyMs
            ? `<span class="speed-tag">⚡ ${(t.latencyMs / 1000).toFixed(1)}s</span>`
            : t.source === 'local'
              ? '<span class="speed-tag local">⚡ 瞬算</span>'
              : '';
        return `
        <div class="speech-bubble" style="border-left-color:${t.color}">
          <div class="speech-row">
            <img class="mini-avatar" src="${getCharacterUrl(t.color)}" alt="" style="border-color:${t.color}" />
            <div>
              <div><strong style="color:${t.color}">${esc(t.speakerName)}</strong>${speedTag}：${esc(t.text)}</div>
              ${t.thought ? `<div class="speech-thought">💭 ${esc(t.thought)}</div>` : ''}
            </div>
          </div>
        </div>`;
      })
      .join('');
    els.transcriptList.scrollTop = els.transcriptList.scrollHeight;

    const newest = m.transcript.at(-1);
    if (newest && !spokenIds.has(newest.id)) {
      spokenIds.add(newest.id);
      audio.speakAI(newest.speakerName, newest.text);
    }
  }

  if (m.liveSpeech) {
    els.liveSpeechBox.classList.remove('hidden');
    els.liveSpeechBox.style.borderLeftColor = m.liveSpeech.color;
    const text = m.liveSpeech.text ? esc(m.liveSpeech.text) : '快速组织语言中…';
    els.liveSpeechBox.innerHTML = `<strong style="color:${m.liveSpeech.color}">${esc(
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
                `<div class="chat-line"><strong style="color:${g.color}">${esc(g.name)}</strong>：${esc(g.text)}</div>`
            )
            .join('')
        : '<div class="chat-empty">👻 淘汰教练和上帝观战者可以在此悄悄吐槽…</div>';
      els.ghostChatList.scrollTop = els.ghostChatList.scrollHeight;
    }
  }
}

function renderSummary(sum) {
  lastSummary = sum;
  const w = document.getElementById('sum-winner');
  w.textContent =
    sum.headline ||
    (sum.winner === 'goose'
      ? '✨ 好人阵营胜利！庄园重归安宁！'
      : sum.winner === 'dodo'
        ? '🤡 呆呆鸟单人截胡获胜！全场被耍得团团转！'
        : sum.winner === 'pelican'
          ? '🦅 鹈鹕锁定胜局！中立单人独赢！'
          : '🦆 坏鸭阵营胜利！古典庄园沦陷！');
  w.style.color =
    sum.winner === 'goose'
      ? '#38bdf8'
      : sum.winner === 'dodo'
        ? '#facc15'
        : sum.winner === 'pelican'
          ? '#a78bfa'
          : '#fb7185';
  const durMin = Math.floor((sum.durationSec || 0) / 60);
  const durSec = (sum.durationSec || 0) % 60;
  const durLabel = sum.durationSec ? ` · 用时 ${durMin > 0 ? `${durMin}分` : ''}${durSec}秒` : '';
  document.getElementById('sum-reason').textContent = `${sum.reason}${durLabel}`;

  const roster = sum.roster || [];
  const winners = pickWinners(sum.winner, roster);
  const mvp = pickMvp(winners);
  renderWinnersRow(winners, mvp);

  document.getElementById('sum-roster').innerHTML = roster
    .map((p) => {
      const parts = [p.alive ? '✅ 存活至终局' : `⚡ ${esc(p.deathReason || '已淘汰')}`];
      if (p.roleId === 'pelican') {
        parts.push(`吞过 ${p.swallowCount ?? 0}`);
      } else if (p.faction === 'duck') {
        parts.push(`击杀 ${p.kills}`);
      } else if (p.faction === 'goose') {
        if (p.roleId === 'sheriff' || p.kills > 0) parts.push(`击杀 ${p.kills}`);
        parts.push(`任务 ${p.tasksDone}`);
      }
      const mvpTag = p === mvp ? '<span class="mvp-chip">🏆 MVP</span>' : '';
      const coachTag = p.isHuman
        ? `<span class="sum-coach-pill human">👤 教练：${esc(p.coachName || '真人')}</span>`
        : `<span class="sum-coach-pill">🤖 系统AI</span>`;
      const modelTag = `<span class="sum-model-pill">🧠 ${esc(p.llmModel || '内置瞬算')}</span>`;
      return `
      <div class="sum-person ${p === mvp ? 'is-mvp' : ''}" style="border-left-color:${p.color}">
        <div style="display:flex;align-items:center;justify-content:space-between;gap:6px">
          <div style="display:flex;align-items:center;gap:7px;min-width:0">
            <img class="mini-avatar" src="${getCharacterUrl(p.color)}" alt="" style="border-color:${p.color}" />
            <strong style="color:${p.color};font-size:14px">${esc(p.name)}</strong>${mvpTag}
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

  if (els.sumTimeline) {
    const events = sum.timeline || [];
    els.sumTimeline.innerHTML = events.length
      ? events
          .map(
            (ev) => `
          <div class="timeline-item kind-${esc(ev.kind || 'info')}">
            <span class="timeline-time">${esc(ev.time || '00:00')}</span>
            <span>${esc(ev.icon || '•')}</span>
            ${ev.room ? `<span class="timeline-room">${esc(ev.room)}</span>` : ''}
            <span class="timeline-text">${esc(ev.text || '')}</span>
          </div>`
          )
          .join('')
      : '<div style="font-size:12px;color:#a8a29e">本局风平浪静，尚未触发特殊事件便已结束。</div>';
  }

  document.getElementById('sum-quotes').innerHTML = sum.quotes.length
    ? sum.quotes
        .map(
          (q) => `
        <div class="speech-bubble" style="border-left-color:${q.color}">
          <div><strong style="color:${q.color}">${esc(q.speakerName)}</strong>（${q.roleName}）：“${esc(q.text)}”</div>
          <div class="speech-thought">💭 真实内心 OS：${esc(q.thought || '（无）')}</div>
        </div>`
        )
        .join('')
    : '<div style="font-size:12px;color:#a8a29e">本局尚未召开圆桌辩论就已分出胜负！</div>';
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
        ${isMvp ? `<em class="mvp-tag">🏆 MVP · ${esc(mvpReason(p))}</em>` : ''}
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
    for (const b of document.querySelectorAll('.seg-tab')) b.classList.toggle('active', b === tabBtn);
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
  myLlm.baseUrl = els.myBaseUrl.value;
  scheduleHumanSync(500);
});
els.myBaseUrl.addEventListener('change', () => flushHumanSync());
els.myBaseUrl.addEventListener('blur', () => flushHumanSync());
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
  els.myApiKey.value = '';
  rememberApiKey = false;
  if (els.myRememberKey) els.myRememberKey.checked = false;
  saveMyLlm();
  syncHuman(true);
  els.llmTestStatus.textContent = '🗑️ 已彻底清除本地与本房内存中的 API Key';
  els.llmTestStatus.style.color = '#6ee7b7';
});

els.btnFetchModels?.addEventListener('click', async () => {
  flushHumanSync();
  els.btnFetchModels.disabled = true;
  els.llmTestStatus.textContent = '⏳ 正在向接口拉取可用模型列表…';
  els.llmTestStatus.style.color = '#fcd34d';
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
      els.llmTestStatus.textContent = `✅ 已获取 ${data.models.length} 个模型（${data.latencyMs}ms），可在下拉框直接切换`;
      els.llmTestStatus.style.color = '#4ade80';
    } else {
      els.llmTestStatus.textContent = `❌ ${data.error || '未能获取模型列表'}`;
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '❌ 获取模型列表失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnFetchModels.disabled = false;
  }
});

els.btnProbeThinking?.addEventListener('click', async () => {
  flushHumanSync();
  els.btnProbeThinking.disabled = true;
  els.llmTestStatus.textContent = '⏳ 正在探测当前模型是否支持思考深度…';
  els.llmTestStatus.style.color = '#fcd34d';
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
      els.llmTestStatus.textContent = `${data.supported ? '✅' : 'ℹ️'} ${data.note}`;
      els.llmTestStatus.style.color = data.supported ? '#4ade80' : '#fcd34d';
    } else {
      els.llmTestStatus.textContent = `❌ ${data.error || '探测思考深度失败'}`;
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '❌ 探测思考深度请求失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnProbeThinking.disabled = false;
  }
});

for (const btn of els.myLlmDrawer.querySelectorAll('.preset-btn')) {
  btn.addEventListener('click', () => {
    myLlm.baseUrl = btn.dataset.url;
    myLlm.model = btn.dataset.model;
    els.myBaseUrl.value = myLlm.baseUrl;
    els.myModel.value = myLlm.model;
    if (btn.dataset.thinking) {
      myLlm.thinkingEffort = btn.dataset.thinking;
      if (els.myThinkingEffort) els.myThinkingEffort.value = myLlm.thinkingEffort;
    }
    syncHuman();
  });
}

els.btnTestLlm.addEventListener('click', async () => {
  flushHumanSync();
  els.btnTestLlm.disabled = true;
  els.llmTestStatus.textContent = `⏳ 正在等模型回复，最多 ${MODEL_TEST_TIMEOUT_MS / 1000} 秒…`;
  els.llmTestStatus.style.color = '#fcd34d';
  try {
    const res = await fetch('/api/test-llm', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(myLlm)
    });
    const data = await res.json();
    if (data.ok) {
      const thinkTag = data.observedReasoning ? ' · 已启用思维链' : '';
      els.llmTestStatus.textContent = `✅ 连接成功，模型回复用时 ${data.latencyMs}ms${thinkTag}`;
      els.llmTestStatus.style.color = '#4ade80';
    } else {
      els.llmTestStatus.textContent = `❌ ${data.error}`;
      els.llmTestStatus.style.color = '#fb7185';
    }
  } catch {
    els.llmTestStatus.textContent = '❌ 测速请求失败';
    els.llmTestStatus.style.color = '#fb7185';
  } finally {
    els.btnTestLlm.disabled = false;
  }
});

els.btnCopyLink.addEventListener('click', async () => {
  const code = activeRoomCode || latestState?.roomCode || '';
  const inviteUrl = code
    ? `${window.location.origin}${window.location.pathname}?room=${encodeURIComponent(code)}`
    : window.location.origin + window.location.pathname;
  const ok = await copyTextToClipboard(inviteUrl);
  els.btnCopyLink.textContent = ok
    ? code
      ? `✅ 已复制 (${code})`
      : '✅ 已复制链接'
    : inviteUrl;
  setTimeout(() => (els.btnCopyLink.textContent = '📋 复制链接'), 1800);
});

els.btnSumCopy?.addEventListener('click', async () => {
  if (!lastSummary) return;
  const report = formatBattleReport(lastSummary);
  const ok = await copyTextToClipboard(report);
  els.btnSumCopy.textContent = ok ? '✅ 已复制战报' : '❌ 复制失败';
  setTimeout(() => (els.btnSumCopy.textContent = '📋 复制战报'), 1800);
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
  els.btnCreateRoom.disabled = true;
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

els.btnRefreshRooms?.addEventListener('click', () => {
  loadPublicRooms();
});

els.portalRoomList?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-join-code]');
  if (!btn) return;
  audio.ensure();
  showPortalError('');
  connect(btn.dataset.joinCode);
});

els.btnTts.addEventListener('click', () => {
  audio.ttsEnabled = !audio.ttsEnabled;
  if (!audio.ttsEnabled) audio.stopSpeech();
  els.btnTts.textContent = audio.ttsEnabled ? '🗣️' : '🔇';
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
els.btnSumLobby.addEventListener('click', () => send({ type: 'return_lobby' }));
els.btnSumRematch.addEventListener('click', () => send({ type: 'start_match' }));
els.btnMute.addEventListener('click', () => {
  audio.muted = !audio.muted;
  if (audio.muted) audio.stopSpeech();
  els.btnMute.textContent = audio.muted ? '🔇' : '🔊';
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
    ? '👁️ 幽灵观战视角 · 单指拖动平移 · 双指捏合缩放'
    : '👁️ 幽灵观战视角 · WASD / 拖动平移 · 滚轮缩放';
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
      renderer.specZoom = Math.max(0.38, Math.min(1.15, renderer.specZoom - Math.sign(e.deltaY) * 0.06));
    }
  },
  { passive: true }
);

const gameCanvas = renderer.canvas;
const activePointers = new Map();
let lastPinchDist = 0;

function clampSpecCamera() {
  renderer.specX = Math.max(200, Math.min(2400, renderer.specX));
  renderer.specY = Math.max(200, Math.min(1660, renderer.specY));
}

function getPinchDistance() {
  const pts = [...activePointers.values()];
  if (pts.length < 2) return 0;
  return Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
}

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
    if (lastPinchDist > 0 && dist > 0) {
      renderer.specZoom = Math.max(0.38, Math.min(1.15, renderer.specZoom * (dist / lastPinchDist)));
    }
    lastPinchDist = dist;
    return;
  }
  const scale = Math.max(0.35, renderer.specZoom || 0.5);
  renderer.specX -= (e.clientX - prev.x) / scale;
  renderer.specY -= (e.clientY - prev.y) / scale;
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
    renderer.specX += mx * 16;
    renderer.specY += my * 16;
    clampSpecCamera();
  }
}, 33);

function loop(now) {
  requestAnimationFrame(loop);
  renderer.render(latestState, now);
}

const initialRoom = normalizeRoomCode(new URLSearchParams(window.location.search).get('room') || '');
if (initialRoom) {
  connect(initialRoom);
} else {
  showPortal();
}
requestAnimationFrame(loop);
