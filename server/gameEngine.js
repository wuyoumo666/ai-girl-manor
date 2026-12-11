import {
  BELL_POINT,
  CCTV_CAMERAS,
  CRISIS_VALVES,
  DOORS,
  getRoomAt,
  POWER_BOX,
  SECURITY_DESK,
  TABLE_SPAWNS,
  TASKS,
  VENTS
} from '../shared/manorMap.js';
import {
  AI_CAST,
  ALERT_BANNER_MS,
  BOMB_FUSE_SEC,
  COACH_WHISPERS_PER_ROUND,
  BOMB_PASS_COOLDOWN_MS,
  CRISIS_DURATION_SEC,
  CRISIS_VALVE_HOLD_SEC,
  DOOR_LOCK_COOLDOWN_SEC,
  DOOR_LOCK_DURATION_SEC,
  EJECT_DURATION_MS,
  EMERGENCY_COOLDOWN_SEC,
  HIDDEN_BODY_STEP_RANGE,
  HUMAN_TURN_SEC,
  INSPECT_COOLDOWN_SEC,
  isDuckRole,
  KILL_COOLDOWN_SEC,
  KILL_RANGE,
  KILL_SOUND_RANGE,
  LIGHTS_AUTO_RESTORE_SEC,
  MORPH_COOLDOWN_SEC,
  MORPH_DURATION_SEC,
  MORPH_REMEMBER_MS,
  MORPH_REMEMBER_RANGE,
  OPENING_KILL_LOCK_SEC,
  PELICAN_EAT_COOLDOWN_SEC,
  PERSONA_PRESETS,
  PLAYER_COLORS,
  PLAYER_HATS,
  PLAYER_RADIUS,
  PLAYER_SPEED,
  RECONNECT_GRACE_MS,
  ROAM_CHAT_RANGE,
  ROLES,
  SABOTAGE_COOLDOWN_SEC,
  SPECIAL_ROLE_IDS,
  createDefaultEnabledRoles,
  TASK_BAR_BATCH_SIZE,
  TASK_DURATION_SEC,
  TASK_RANGE,
  VENT_RANGE,
  VOTE_DURATION_SEC
} from '../shared/protocol.js';
import {
  extractAccusedTargets,
  ManorMeetingBrain,
  MAX_FOLLOWUP_SPEECHES,
  parseCoachVoteHint,
  selectNextFollowUpSpeaker
} from './aiMeeting.js';
import { initRoundPlaybook, recordRoundMemory } from './aiMemory.js';
import { stepAIRoam } from './aiMotion.js';
import {
  canPlayerSeeBody,
  canPlayerSeePoint,
  isWithinReach,
  dist2D,
  isSegmentClear,
  resolveBodyCollisions,
  resolveWallCollision
} from './physics.js';

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

export class ManorGameEngine {
  constructor(onEvent = () => {}, options = {}) {
    this.onEvent = onEvent;
    this.roomCode = String(options.roomCode || '').trim().toUpperCase();
    this.isPublic = options.isPublic !== undefined ? Boolean(options.isPublic) : true;
    this.meetingBrain = new ManorMeetingBrain();
    this.phase = 'lobby'; // 'lobby' | 'roam' | 'alert' | 'discuss' | 'vote' | 'eject' | 'ended'
    this.humans = new Map();
    this.hostId = null;
    this.lobbyChat = [];
    this.ghostChat = [];
    this.totalPlayers = 6; // 5~8 players
    this.duckCount = 1;
    this.enableSpecialRoles = true;
    this.enabledRoles = createDefaultEnabledRoles(true);
    this.shareHostLlmForBots =
      options.shareHostLlmForBots !== undefined ? Boolean(options.shareHostLlmForBots) : true; // Public online rooms pass false by default; local unit tests keep true!
    this.shareHostLlmOwnerId = null;

    this.globalLlmConfig = {
      enabled: false,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      apiKey: ''
    };

    this.players = [];
    this.bodies = [];
    this.roamChatLog = [];
    this.lightsOut = false;
    this.lightsOutAt = 0;
    this.powerFixProgress = 0;
    this.fireCrisis = null; // { startedAt, expiresAt, valves: { [valveId]: { fixed, progress, by } } }
    this.lastSabotageAt = 0;
    this.doorLocks = new Map(); // doorId -> expiresAt
    this.lastDoorLockAt = 0;
    this.totalTasksCompleted = 0;
    this.roamStartedAt = 0;
    this.pendingCanadianReport = null; // { killerId, bodyId, triggerAt }

    this.meeting = null;
    this.meetingHistory = [];
    this.roundNumber = 0;
    this.matchSeq = 0;
    this.meetingSeq = 0;
    this.ejectResult = null;
    this.phaseEndsAt = 0;
    this.summary = null;
    this.allQuotes = [];
    this.matchStartedAt = 0;
    this.matchTimeline = [];
    this.actionFrames = [];
    this._coachReplayCache = new Map();
    this.lastActionSampleAt = 0;
    this.fullMeetingRecords = [];
    this.commitments = [];
  }

  formatElapsedSec(sec) {
    const s = Math.max(0, Math.round(sec || 0));
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  }

  recordActionFrame(now = Date.now(), tag = '', sounds = []) {
    if (!this.players.length) return;
    this._coachReplayCache.clear();
    const sec = Math.max(0, Math.round((now - (this.matchStartedAt || now)) / 1000));
    const round = (this.roundNumber || 0) + 1;
    const closedDoors = this.getClosedDoors(now).map((d) => ({ id: d.id, x: d.x, y: d.y, w: d.w, h: d.h }));
    const frame = {
      t: now,
      sec,
      time: this.formatElapsedSec(sec),
      round,
      tag: tag || '',
      lightsOut: Boolean(this.lightsOut),
      closedDoors,
      players: this.players.map((p) => {
        const disp = this.getDisplayedIdentity(p, now);
        return {
          id: p.id,
          name: p.name,
          color: p.color,
          role: p.role,
          alive: p.alive,
          swallowedBy: p.swallowedBy || '',
          x: Math.round(p.x),
          y: Math.round(p.y),
          roomName: getRoomAt(p.x, p.y).name,
          morphed: Boolean(disp.morphed),
          dispName: disp.name,
          dispColor: disp.color,
          doingTask: Boolean(p.doingTaskId)
        };
      }),
      bodies: this.bodies.map((b) => ({
        id: b.id,
        hiddenFromGood: Boolean(b.hiddenFromGood),
        victimName: b.victimName,
        x: Math.round(b.x),
        y: Math.round(b.y),
        roomName: b.roomName || getRoomAt(b.x, b.y).name
      })),
      sounds: Array.isArray(sounds) ? sounds : []
    };
    this.actionFrames.push(frame);
    if (this.actionFrames.length > 260) {
      this.actionFrames.shift();
    }
    this.lastActionSampleAt = now;
  }

  /**
   * Builds a strictly first-person POV key-moment replay for a living coach during Round Table.
   * Preserves exact fog-of-war, lights-out, walls/doors, proximity sounds, and Morphling disguises
   * (seeing two "2号" live replays as two "2号" without ever leaking the real Morphling!).
   */
  getCoachReplayFor(clientId) {
    if (this.getViewerMode(clientId) !== 'coach') return null;
    if (this.phase !== 'discuss' && this.phase !== 'vote') return null;
    const curRound = this.roundNumber || 1;
    const cacheKey = `${curRound}|${clientId}|${this.actionFrames.length}`;
    if (this._coachReplayCache?.has(cacheKey)) {
      return this._coachReplayCache.get(cacheKey);
    }
    const roundFrames = this.actionFrames.filter((f) => f.round === curRound);
    if (!roundFrames.length) {
      this._coachReplayCache?.set(cacheKey, []);
      return [];
    }

    const povFrames = [];
    let prevRoom = '';
    let prevLights = false;
    const seenBodyKeys = new Set();
    for (const f of roundFrames) {
      const meAt = f.players.find((p) => p.id === clientId);
      if (!meAt || !meAt.alive || meAt.swallowedBy) continue;
      const observer = {
        x: meAt.x,
        y: meAt.y,
        role: meAt.role,
        alive: true
      };
      const visibleOthers = f.players.filter(
        (o) =>
          o.id !== clientId &&
          o.alive &&
          !o.swallowedBy &&
          canPlayerSeePoint(observer, o.x, o.y, f.lightsOut, f.closedDoors)
      );
      const visList = [
        {
          name: meAt.name,
          color: meAt.color,
          x: meAt.x,
          y: meAt.y,
          roomName: meAt.roomName,
          isSelf: true
        },
        ...visibleOthers.map((o) => {
          const revealMate = isDuckRole(meAt.role) && isDuckRole(o.role);
          return {
            name: revealMate ? o.name : o.dispName,
            color: o.dispColor,
            x: o.x,
            y: o.y,
            roomName: o.roomName,
            isSelf: false
          };
        })
      ];
      // Detect twin sightings in POV (two distinct visible characters displaying the same seat name, e.g. two "2号")
      const nameCounts = new Map();
      for (const vp of visList) {
        nameCounts.set(vp.name, (nameCounts.get(vp.name) || 0) + 1);
      }
      const twinNames = [...nameCounts.entries()].filter(([, cnt]) => cnt >= 2).map(([n]) => n);
      const visBodies = f.bodies.filter((b) => canPlayerSeeBody(observer, b, f.lightsOut, f.closedDoors));
      const newlySeenBodies = visBodies.filter((b) => {
        const key = b.id || `${b.victimName}@${b.roomName}`;
        if (seenBodyKeys.has(key)) return false;
        seenBodyKeys.add(key);
        return true;
      });
      const heardSounds = (f.sounds || []).filter((s) => dist2D(meAt.x, meAt.y, s.x, s.y) <= KILL_SOUND_RANGE);

      const tags = [];
      if (twinNames.length) tags.push(`🎭 同屏两个${twinNames.join('、')}`);
      if (newlySeenBodies.length) tags.push(`⚡ 发现${newlySeenBodies[0].victimName}倒地`);
      if (heardSounds.length) tags.push(`🔊 听到${heardSounds[0].roomName}方向响动`);
      if (f.lightsOut && !prevLights) tags.push('⚡ 全场停电');
      if (meAt.roomName !== prevRoom) tags.push(`📍 进入${meAt.roomName}`);
      const priority =
        (twinNames.length ? 10 : 0) +
        (newlySeenBodies.length ? 9 : 0) +
        (heardSounds.length ? 8 : 0) +
        (f.lightsOut !== prevLights ? 6 : 0) +
        (visibleOthers.length >= 2 ? 4 : visibleOthers.length ? 2 : 0) +
        (meAt.roomName !== prevRoom ? 1 : 0);

      povFrames.push({
        sec: f.sec,
        time: f.time,
        lightsOut: f.lightsOut,
        myRoom: meAt.roomName,
        myX: meAt.x,
        myY: meAt.y,
        closedDoors: f.closedDoors,
        visiblePlayers: visList,
        visibleBodies: visBodies.map((b) => ({ victimName: b.victimName, x: b.x, y: b.y, roomName: b.roomName })),
        heardSounds: heardSounds.map((s) => ({ roomName: s.roomName, x: s.x, y: s.y, label: s.label || '打斗惨叫声' })),
        highlight: tags.join(' · ') || `${meAt.roomName}（见${visibleOthers.map((o) => o.dispName).join('、') || '无人'}）`,
        priority
      });
      prevRoom = meAt.roomName;
      prevLights = f.lightsOut;
    }

    if (povFrames.length <= 12) {
      const result = povFrames.map(({ priority, ...rest }) => rest);
      this._coachReplayCache?.set(cacheKey, result);
      return result;
    }
    // Keep highest-signal moments + chronological anchors (max 12 frames)
    const pickedIdx = new Set([0, povFrames.length - 1]);
    const byPriority = povFrames
      .map((fr, idx) => ({ idx, priority: fr.priority }))
      .sort((a, b) => b.priority - a.priority);
    for (const item of byPriority) {
      if (pickedIdx.size >= 12) break;
      pickedIdx.add(item.idx);
    }
    const result = [...pickedIdx]
      .sort((a, b) => a - b)
      .map((idx) => {
        const { priority, ...rest } = povFrames[idx];
        return rest;
      });
    this._coachReplayCache?.set(cacheKey, result);
    return result;
  }

  buildFactCheckData() {
    const roomTrails = {};
    const pairCoTravel = {};
    const morphLog = [];
    const byRound = new Map();
    for (const f of this.actionFrames) {
      if (!byRound.has(f.round)) byRound.set(f.round, []);
      byRound.get(f.round).push(f);
    }

    for (const [round, frames] of byRound.entries()) {
      const trails = {};
      const pairs = {};
      const activeMorphs = new Map();
      const seatNames = this.players.map((p) => p.name);

      for (const f of frames) {
        const livingByName = new Map();
        for (const p of f.players) {
          if (!p.alive || p.swallowedBy) continue;
          livingByName.set(p.name, p);
          if (!trails[p.name]) trails[p.name] = [];
          const list = trails[p.name];
          const prev = list.at(-1);
          if (prev && prev.room === p.roomName) {
            prev.endSec = f.sec;
            prev.endTime = f.time;
          } else {
            list.push({ room: p.roomName, startSec: f.sec, endSec: f.sec, startTime: f.time, endTime: f.time });
          }
          if (p.morphed && p.dispName !== p.name) {
            const cur = activeMorphs.get(p.name);
            if (cur && cur.asName === p.dispName && cur.room === p.roomName) {
              cur.endSec = f.sec;
              cur.endTime = f.time;
            } else {
              const rec = {
                round,
                realName: p.name,
                asName: p.dispName,
                room: p.roomName,
                startSec: f.sec,
                endSec: f.sec,
                startTime: f.time,
                endTime: f.time
              };
              morphLog.push(rec);
              activeMorphs.set(p.name, rec);
            }
          } else {
            activeMorphs.delete(p.name);
          }
        }

        // Compute pairwise co-travel segments & exact separation point
        for (let i = 0; i < seatNames.length; i++) {
          for (let j = i + 1; j < seatNames.length; j++) {
            const aName = seatNames[i];
            const bName = seatNames[j];
            const a = livingByName.get(aName);
            const b = livingByName.get(bName);
            if (!a || !b) continue;
            const key = `${aName}|${bName}`;
            const together = a.roomName === b.roomName && dist2D(a.x, a.y, b.x, b.y) <= 320;
            if (!pairs[key]) pairs[key] = { shared: [], split: null, _wasTogether: false };
            const rec = pairs[key];
            if (together) {
              const last = rec.shared.at(-1);
              if (last && last.room === a.roomName && f.sec - last.endSec <= 4) {
                last.endSec = f.sec;
                last.endTime = f.time;
              } else {
                rec.shared.push({
                  room: a.roomName,
                  startSec: f.sec,
                  endSec: f.sec,
                  startTime: f.time,
                  endTime: f.time
                });
              }
              rec._wasTogether = true;
            } else if (rec._wasTogether) {
              if (a.roomName !== b.roomName) {
                rec.split = {
                  sec: f.sec,
                  time: f.time,
                  roomA: a.roomName,
                  roomB: b.roomName
                };
                rec._wasTogether = false;
              }
            }
          }
        }
      }

      const cleanPairs = {};
      for (const [k, v] of Object.entries(pairs)) {
        if (v.shared.length) cleanPairs[k] = { shared: v.shared, split: v.split };
      }
      roomTrails[round] = trails;
      pairCoTravel[round] = cleanPairs;
    }

    return { roomTrails, pairCoTravel, morphLog };
  }

  buildTurningPoints() {
    const highKinds = new Set(['kill', 'eject', 'rescue', 'commitment', 'swallow', 'swing']);
    const items = [];
    for (const ev of this.matchTimeline) {
      if (highKinds.has(ev.kind) || /救出|独赢|放逐|违约|守约|反转/.test(ev.text)) {
        items.push({ ...ev });
      }
    }
    for (const mr of this.fullMeetingRecords) {
      for (const sw of mr.voteSwings || []) {
        const preTag = sw.preSource === 'rule_estimate' ? '规则估算 ' : '';
        let detail = '';
        if (sw.catalyst?.kind === 'coach_whisper') {
          detail = `，执行教练密令`;
        } else if (sw.catalyst?.kind === 'speech') {
          detail = `，受 ${sw.catalyst.speakerName} 发言影响`;
        }
        items.push({
          sec: sw.sec || 0,
          time: sw.time || `R${mr.round}`,
          round: mr.round,
          icon: '🔄',
          kind: 'swing',
          room: '红毯圆桌',
          text: `${sw.voterName} 改票（${preTag}${sw.fromName} → ${sw.toName}）${detail}`
        });
      }
    }
    return items.slice(0, 14);
  }

  createCommitment(requester, keeper, kind, roomName, now = Date.now()) {
    if (!requester?.alive || !keeper?.alive || requester.id === keeper.id) return null;
    const labels = {
      wait_at_door: '在门口等我',
      fix_power_together: '一起去修电',
      escort_task: '你做任务，我放风'
    };
    const kindLabel = labels[kind] || '结伴同行';
    // Deduplicate active commitment between same pair
    const existing = this.commitments.find(
      (c) => c.status === 'active' && c.requesterId === requester.id && c.keeperId === keeper.id && c.kind === kind
    );
    if (existing) return existing;

    const sec = Math.max(0, Math.round((now - (this.matchStartedAt || now)) / 1000));
    const rec = {
      id: `cm_${now}_${Math.random().toString(36).slice(2, 5)}`,
      round: (this.roundNumber || 0) + 1,
      kind,
      kindLabel,
      requesterId: requester.id,
      requesterName: requester.name,
      keeperId: keeper.id,
      keeperName: keeper.name,
      roomName,
      promisedSec: sec,
      promisedTime: this.formatElapsedSec(sec),
      promisedAt: now,
      expiresAt: now + (kind === 'fix_power_together' ? 14000 : 8000),
      startDistReq: kind === 'fix_power_together' ? dist2D(requester.x, requester.y, POWER_BOX.x, POWER_BOX.y) : 0,
      startDistKeep: kind === 'fix_power_together' ? dist2D(keeper.x, keeper.y, POWER_BOX.x, POWER_BOX.y) : 0,
      reqParticipated: false,
      keepParticipated: false,
      status: 'active',
      outcomeText: '',
      resolvedAt: 0
    };
    this.commitments.push(rec);
    if (this.commitments.length > 40) this.commitments.shift();
    // Separate promise from actual execution: oral agreement alone does NOT prove staying together!
    requester.addClue(
      `在${roomName}，${keeper.name}口头答应「${kindLabel}」（仅代表说过约定，是否守约看后续行动）`,
      null,
      0,
      now
    );
    return rec;
  }

  getActiveKeeperCommitment(playerId) {
    return (
      this.commitments.find(
        (c) => c.status === 'active' && c.keeperId === playerId && (c.kind === 'wait_at_door' || c.kind === 'escort_task')
      ) || null
    );
  }

  hasActiveKeeperCommitment(playerId) {
    return Boolean(this.getActiveKeeperCommitment(playerId));
  }

  markPowerParticipation(playerId) {
    for (const c of this.commitments) {
      if (c.status !== 'active' || c.kind !== 'fix_power_together') continue;
      if (c.requesterId === playerId) c.reqParticipated = true;
      if (c.keeperId === playerId) c.keepParticipated = true;
    }
  }

  stepCommitments(now = Date.now()) {
    for (const c of this.commitments) {
      if (c.status !== 'active') continue;
      const req = this.players.find((p) => p.id === c.requesterId);
      const keep = this.players.find((p) => p.id === c.keeperId);
      if (!req?.alive || !keep?.alive || req.swallowedBy || keep.swallowedBy) {
        c.status = 'cancelled';
        c.resolvedAt = now;
        continue;
      }
      const reqRoom = getRoomAt(req.x, req.y).name;
      const keepRoom = getRoomAt(keep.x, keep.y).name;
      const d = dist2D(req.x, req.y, keep.x, keep.y);

      if (c.kind === 'fix_power_together') {
        const dReqPower = dist2D(req.x, req.y, POWER_BOX.x, POWER_BOX.y);
        const dKeepPower = dist2D(keep.x, keep.y, POWER_BOX.x, POWER_BOX.y);
        if (this.lightsOut) {
          if (reqRoom === '配电室' || dReqPower <= 240 || c.startDistReq - dReqPower >= 120) {
            c.reqParticipated = true;
          }
          if (keepRoom === '配电室' || dKeepPower <= 240 || c.startDistKeep - dKeepPower >= 120) {
            c.keepParticipated = true;
          }
        }
        if (!this.lightsOut) {
          // Only credit "kept" if BOTH actually moved toward / arrived at / repaired Electrical!
          if (c.reqParticipated && c.keepParticipated) {
            c.status = 'kept';
            c.resolvedAt = now;
            c.outcomeText = '两人共同赶赴配电室并参与恢复供电';
            req.ai.relationScores ||= new Map();
            req.ai.relationScores.set(keep.name, (req.ai.relationScores.get(keep.name) || 0) + 20);
            req.addClue(`${keep.name}守约一起修好了电闸（实际行动验证）`, keep.name, -14, now);
            this.recordTimeline('🤝', 'commitment', `${keep.name} 守约与 ${req.name} 一起完成了「${c.kindLabel}」`, '配电室', now);
          } else {
            c.status = 'ended_early';
            c.resolvedAt = now;
            c.outcomeText = '第三人已先恢复供电，约定提前结束';
          }
        } else if (now - c.promisedAt > 3000 && d > 440 && keepRoom !== '配电室' && dKeepPower > 460) {
          c.status = 'broken';
          c.resolvedAt = now;
          c.outcomeText = `答应一起修电却中途改去了${keepRoom}`;
          req.ai.relationScores ||= new Map();
          req.ai.relationScores.set(keep.name, (req.ai.relationScores.get(keep.name) || 0) - 26);
          keep.ai.credibility = (keep.ai.credibility || 0) - 22;
          req.addClue(`${keep.name}答应「一起去修电」，但中途脱队去了${keepRoom}（违约）`, keep.name, 22, now);
          this.recordTimeline('💔', 'commitment', `${keep.name} 违背与 ${req.name} 的「${c.kindLabel}」约定，中途离开去了${keepRoom}`, keepRoom, now);
        } else if (now >= c.expiresAt) {
          if (c.reqParticipated && c.keepParticipated) {
            c.status = 'kept';
            c.resolvedAt = now;
            c.outcomeText = '两人共同前往配电室修电';
          } else {
            c.status = 'broken';
            c.resolvedAt = now;
            c.outcomeText = '约定一起修电但未能共同行动';
          }
        }
        continue;
      }

      // wait_at_door / escort_task
      if (keepRoom !== c.roomName && d > 360) {
        c.status = 'broken';
        c.resolvedAt = now;
        c.outcomeText = `承诺「${c.kindLabel}」却中途离开去了${keepRoom}`;
        req.ai.relationScores ||= new Map();
        req.ai.relationScores.set(keep.name, (req.ai.relationScores.get(keep.name) || 0) - 30);
        keep.ai.credibility = (keep.ai.credibility || 0) - 25;
        req.addClue(`${keep.name}在${c.roomName}答应「${c.kindLabel}」，但中途离开去了${keepRoom}（违约）`, keep.name, 24, now);
        this.recordTimeline('💔', 'commitment', `${keep.name} 违背对 ${req.name} 的「${c.kindLabel}」承诺，中途离开去了${keepRoom}`, c.roomName, now);
      } else if (now >= c.expiresAt || (!req.doingTaskId && now - c.promisedAt >= 4500 && d <= 320)) {
        c.status = 'kept';
        c.resolvedAt = now;
        c.outcomeText = `全程在${c.roomName}守约完成`;
        req.ai.relationScores ||= new Map();
        req.ai.relationScores.set(keep.name, (req.ai.relationScores.get(keep.name) || 0) + 22);
        req.addClue(`${keep.name}在${c.roomName}全程守约完成了「${c.kindLabel}」（实际行动验证）`, keep.name, -16, now);
        this.recordTimeline('🤝', 'commitment', `${keep.name} 在${c.roomName}守约完成了对 ${req.name} 的「${c.kindLabel}」承诺`, c.roomName, now);
      }
    }
  }

  recordTimeline(icon, kind, text, room = '', now = Date.now()) {
    if (!text) return;
    const sec = Math.max(0, Math.round((now - (this.matchStartedAt || now)) / 1000));
    const mm = String(Math.floor(sec / 60)).padStart(2, '0');
    const ss = String(sec % 60).padStart(2, '0');
    this.matchTimeline.push({
      sec,
      time: `${mm}:${ss}`,
      round: (this.roundNumber || 0) + 1,
      icon,
      kind,
      room: room || '',
      text
    });
    if (this.matchTimeline.length > 60) this.matchTimeline.shift();
  }

  getPlayerLlmDisplayLabel(player) {
    if (player?.llmConfig?.enabled && player.llmConfig.apiKey && player.llmConfig.baseUrl && player.llmConfig.model) {
      return player.llmConfig.model;
    }
    if (this.shareHostLlmForBots && this.hostId && (!this.shareHostLlmOwnerId || this.shareHostLlmOwnerId === this.hostId)) {
      const host = this.humans.get(this.hostId);
      if (host?.llmConfig?.enabled && host.llmConfig.apiKey && host.llmConfig.baseUrl && host.llmConfig.model) {
        return `${host.llmConfig.model}（请客）`;
      }
    }
    return '内置瞬算';
  }

  pickUniqueAppearance(excludeId = null) {
    const usedColors = new Set();
    const usedHats = new Set();
    for (const [id, h] of this.humans.entries()) {
      if (id === excludeId) continue;
      usedColors.add(h.color);
      usedHats.add(h.hat);
    }
    const color =
      PLAYER_COLORS.find((c) => !usedColors.has(c.hex))?.hex ||
      PLAYER_COLORS[this.humans.size % PLAYER_COLORS.length].hex;
    const hat =
      PLAYER_HATS.find((h) => !usedHats.has(h.id))?.id ||
      PLAYER_HATS[this.humans.size % PLAYER_HATS.length].id;
    return { color, hat };
  }

  ensureHost() {
    const prevHostId = this.hostId;
    if (prevHostId) {
      const current = this.humans.get(prevHostId);
      if (current && current.connected) {
        if (this.shareHostLlmForBots && !this.shareHostLlmOwnerId) {
          this.shareHostLlmOwnerId = prevHostId;
        }
        return;
      }
    }
    const next = [...this.humans.values()].find((h) => h.connected);
    const nextHostId = next ? next.id : null;
    this.hostId = nextHostId;
    if (!prevHostId && nextHostId) {
      if (this.shareHostLlmForBots && !this.shareHostLlmOwnerId) {
        this.shareHostLlmOwnerId = nextHostId;
      }
      return;
    }
    // Security & billing: NEVER transfer paid host-sharing responsibility to a new host automatically!
    if (prevHostId && nextHostId !== prevHostId) {
      this.shareHostLlmForBots = false;
      this.shareHostLlmOwnerId = null;
    }
  }

  registerHuman(clientId, cfg = {}) {
    const existing = this.humans.get(clientId);
    const defaults = existing
      ? { color: existing.color, hat: existing.hat }
      : this.pickUniqueAppearance(clientId);

    const validColor = PLAYER_COLORS.some((c) => c.hex === cfg.color) ? cfg.color : defaults.color;
    const skinDefaultName = PLAYER_COLORS.find((c) => c.hex === validColor)?.name.split('·')[0] || `庄园客${this.humans.size + 1}`;
    const rawName = String(cfg.name ?? existing?.name ?? skinDefaultName).trim().slice(0, 12);
    const name = !rawName || rawName === '大鹅侦探' ? skinDefaultName : rawName;
    const wantSpectator =
      cfg.spectator !== undefined ? Boolean(cfg.spectator) : Boolean(existing?.spectator);
    const otherSeated = [...this.humans.values()].filter((h) => h.connected && !h.spectator && h.id !== clientId).length;
    const spectator = wantSpectator || otherSeated >= 8;
    const validHat = PLAYER_HATS.some((h) => h.id === cfg.hat) ? cfg.hat : defaults.hat;
    const defaultPersona = PERSONA_PRESETS[0].style;
    const persona =
      String(cfg.persona !== undefined ? cfg.persona : existing?.persona ?? defaultPersona)
        .trim()
        .slice(0, 64) || defaultPersona;
    const prevLlm = existing?.llmConfig || {
      enabled: false,
      baseUrl: 'https://api.deepseek.com',
      model: 'deepseek-flash',
      apiKey: '',
      thinkingEffort: 'none'
    };
    let nextLlm = prevLlm;
    if (cfg.llmConfig) {
      const nextBaseUrl = String(cfg.llmConfig.baseUrl || 'https://api.deepseek.com').trim();
      const baseUrlChanged = Boolean(prevLlm.baseUrl && nextBaseUrl !== prevLlm.baseUrl);
      // Security: NEVER carry a stored API key over to a different baseUrl (blocks baseUrl-swap exfiltration).
      const nextApiKey =
        cfg.llmConfig.apiKey !== undefined
          ? String(cfg.llmConfig.apiKey).trim()
          : baseUrlChanged
            ? ''
            : prevLlm.apiKey;
      nextLlm = {
        enabled: Boolean(cfg.llmConfig.enabled),
        baseUrl: nextBaseUrl,
        model: String(cfg.llmConfig.model || 'deepseek-flash').trim(),
        apiKey: nextApiKey,
        thinkingEffort: String(cfg.llmConfig.thinkingEffort ?? prevLlm.thinkingEffort ?? 'none').trim() || 'none'
      };
    }

    const human = {
      id: clientId,
      name,
      color: validColor,
      hat: validHat,
      persona,
      spectator,
      llmConfig: nextLlm,
      ready: existing ? existing.ready : false,
      revealedSpectator: existing ? Boolean(existing.revealedSpectator) : false,
      eliminatedChoiceAck: existing ? Boolean(existing.eliminatedChoiceAck) : false,
      connected: true,
      disconnectedAt: 0,
      voiceEnabled: existing ? existing.voiceEnabled : false,
      talking: false,
      input: existing?.input || { mx: 0, my: 0, interact: false }
    };
    this.humans.set(clientId, human);
    this.ensureHost();

    // Sync appearance/persona/API config if reconnecting to an in-match AI fighter (keep numeric seat name!)
    const activePlayer = this.players.find((p) => p.id === clientId);
    if (activePlayer) {
      activePlayer.coachName = human.name;
      activePlayer.color = human.color;
      activePlayer.hat = human.hat;
      activePlayer.persona = human.persona;
      activePlayer.llmConfig = human.llmConfig;
    }
    return human;
  }

  getPlayerLlmConfig(player) {
    if (player?.llmConfig?.enabled && player.llmConfig.apiKey && player.llmConfig.baseUrl && player.llmConfig.model) {
      return player.llmConfig;
    }
    // Testing convenience toggle: ONLY share when enabled explicitly by the CURRENT host (never auto-billed after host transfer!)
    if (this.shareHostLlmForBots && this.hostId && (!this.shareHostLlmOwnerId || this.shareHostLlmOwnerId === this.hostId)) {
      const host = this.humans.get(this.hostId);
      if (host?.llmConfig?.enabled && host.llmConfig.apiKey && host.llmConfig.baseUrl && host.llmConfig.model) {
        return host.llmConfig;
      }
    }
    return null;
  }

  sendCoachWhisper(clientId, text, now = Date.now()) {
    if (this.phase === 'lobby' || this.phase === 'ended') {
      return { ok: false, error: '当前不在对局中' };
    }
    // The eject screen closes the round; a whisper sent here would be wiped by the next round's refresh.
    if (this.phase === 'eject') return { ok: false, error: '放逐结算中，下一轮开始后再发' };
    if (this.phase === 'vote') return { ok: false, error: '讨论已结束，AI 已开始定票' };
    const p = this.players.find((pl) => pl.id === clientId && pl.alive);
    if (!p) return { ok: false, error: '你的 AI 已被淘汰或未参赛' };
    if (p.whispersLeft <= 0) {
      return {
        ok: false,
        error: this.phase === 'roam' ? '本轮行动密令已用完，开会时可再发 1 条' : '本次圆桌密令已用完，下轮开始后再发'
      };
    }
    const clean = String(text || '').trim().slice(0, 80);
    if (!clean) return { ok: false, error: '密令内容不能为空' };

    const isRoam = this.phase === 'roam';
    p.whispersLeft = Math.max(0, p.whispersLeft - 1);
    p.coachWhisper = {
      text: clean,
      at: now,
      scope: isRoam ? 'roam' : 'meeting',
      ack: isRoam ? '🎧 收到教练密令，正在贯彻执行…' : '🎧 圆桌密令已收到，发言与投票优先服从！'
    };
    p.lastThought = `🎧 收到教练绝密指示：“${clean}”`;
    const hadPrefetchForSeat = this.meetingBrain.prefetchCache?.has(p.id);
    this.meetingBrain.clearPrefetch(p.id);
    if (this.phase === 'roam') {
      p.ai.pendingWhisper = { text: clean, at: now };
      // Immediately invalidate any in-flight routine patrol decision so it can never overwrite this whisper.
      if (p.ai.tactical) {
        p.ai.tactical.reqSeq = (p.ai.tactical.reqSeq || 0) + 1;
      }
    } else if (
      (this.phase === 'alert' || (this.phase === 'discuss' && this.meeting && !this.meeting.aiSpeakingBusy)) &&
      hadPrefetchForSeat
    ) {
      this.prefetchNextRegularSpeaker();
    }
    this.onEvent({ type: 'coach_whisper_sent', playerId: p.id });
    return { ok: true };
  }

  recordStrategyNote(player, thought, round = 1) {
    if (!player?.ai || !thought) return;
    const clean = String(thought).replace(/\s+/g, ' ').trim().slice(0, 52);
    if (!clean || clean === '梳理路线再定票') return;
    if (!Array.isArray(player.ai.strategyNotes)) player.ai.strategyNotes = [];
    const tag = `[第${round}轮] ${clean}`;
    const prefix = `[第${round}轮] `;
    const prevIdx = player.ai.strategyNotes.findIndex((n) => n.startsWith(prefix));
    if (prevIdx >= 0) {
      player.ai.strategyNotes[prevIdx] = tag;
    } else {
      player.ai.strategyNotes.push(tag);
      if (player.ai.strategyNotes.length > 2) player.ai.strategyNotes.shift();
    }
  }

  getViewerMode(clientId) {
    if (this.phase === 'ended') return 'spectator';
    const me = this.players.find((p) => p.id === clientId) || null;
    if (!me) return 'spectator';
    if (me.alive) return 'coach';
    const h = this.humans.get(clientId);
    return h?.revealedSpectator ? 'spectator' : 'guess';
  }

  choosePostElimMode(clientId, mode = 'guess') {
    if (this.phase === 'lobby' || this.phase === 'ended') return { ok: false, error: '当前不在对局中' };
    const h = this.humans.get(clientId);
    const me = this.players.find((p) => p.id === clientId);
    if (!h || !me) return { ok: false, error: '未找到你的参赛记录' };
    if (me.alive) return { ok: false, error: '你的 AI 尚未正式淘汰，仍在对局中' };
    if (mode === 'reveal') {
      h.revealedSpectator = true;
      h.eliminatedChoiceAck = true;
      return { ok: true, viewerMode: 'spectator' };
    }
    if (h.revealedSpectator) {
      return { ok: false, error: '本局已揭晓身份转为观战，无法退回教练或竞猜视角' };
    }
    h.eliminatedChoiceAck = true;
    return { ok: true, viewerMode: 'guess' };
  }

  /**
   * Whitelist of socket messages the official coach client sends. Coaches never steer their fighter
   * directly (move/kill/vote/speak/tasks), so any other type is dropped and returns false.
   */
  handleClientMessage(clientId, msg = {}, now = Date.now()) {
    switch (msg?.type) {
      case 'update_human':
        this.registerHuman(clientId, msg.config || {});
        return true;
      case 'toggle_ready':
        this.toggleHumanReady(clientId);
        return true;
      case 'lobby_chat':
        this.addLobbyChat(clientId, msg.text, now);
        return true;
      case 'ghost_chat':
        this.addGhostChat(clientId, msg.text, now);
        return true;
      case 'coach_whisper':
        this.sendCoachWhisper(clientId, msg.text, now);
        return true;
      case 'choose_post_elim':
        this.choosePostElimMode(clientId, msg.mode === 'reveal' ? 'reveal' : 'guess');
        return true;
      case 'update_lobby':
        this.updateLobbySettings(msg.settings || {}, clientId);
        return true;
      case 'start_match':
        this.startMatch(clientId, now);
        return true;
      case 'return_lobby':
        this.returnToLobby(clientId);
        return true;
      default:
        return false;
    }
  }

  markHumanDisconnected(clientId, now = Date.now()) {
    const h = this.humans.get(clientId);
    if (!h) return;
    if (this.phase === 'lobby' || this.phase === 'ended') {
      this.humans.delete(clientId);
      this.ensureHost();
      return;
    }
    h.connected = false;
    h.disconnectedAt = now;
    h.input = { mx: 0, my: 0, interact: false };
    this.ensureHost();
  }

  removeHuman(clientId) {
    this.humans.delete(clientId);
    this.ensureHost();
    // Fighters are autonomous: a timed-out coach only takes their private API with them, the AI keeps playing on the built-in brain.
    const p = this.players.find((pl) => pl.id === clientId);
    if (p) p.llmConfig = null;
  }

  toggleHumanReady(clientId) {
    if (this.phase !== 'lobby') return false;
    const h = this.humans.get(clientId);
    if (!h) return false;
    h.ready = !h.ready;
    return h.ready;
  }

  addLobbyChat(clientId, text, now = Date.now()) {
    const h = this.humans.get(clientId);
    const clean = String(text || '').trim().slice(0, 80);
    if (!h || !clean) return false;
    this.lobbyChat.push({
      id: `lc_${now}_${Math.random().toString(36).slice(2, 5)}`,
      senderId: h.id,
      name: h.name,
      color: h.color,
      text: clean,
      time: now
    });
    if (this.lobbyChat.length > 25) this.lobbyChat.shift();
    return true;
  }

  addGhostChat(clientId, text, now = Date.now()) {
    const h = this.humans.get(clientId);
    if (!h || this.getViewerMode(clientId) !== 'spectator') return false;
    const clean = String(text || '').trim().slice(0, 80);
    if (!clean) return false;
    this.ghostChat.push({
      id: `gc_${now}_${Math.random().toString(36).slice(2, 5)}`,
      senderId: h.id,
      name: h.name,
      color: h.color,
      text: clean,
      time: now
    });
    if (this.ghostChat.length > 30) this.ghostChat.shift();
    return true;
  }

  updateLobbySettings(cfg = {}, clientId = null) {
    if (this.phase !== 'lobby') return false;
    if (clientId && this.hostId && clientId !== this.hostId) return false;
    if (cfg.totalPlayers >= 5 && cfg.totalPlayers <= 8) this.totalPlayers = Math.floor(cfg.totalPlayers);
    if (cfg.duckCount === 1 || cfg.duckCount === 2) this.duckCount = cfg.duckCount;
    if (cfg.enabledRoles && typeof cfg.enabledRoles === 'object') {
      const providedKeys = Object.keys(cfg.enabledRoles);
      const isFullPresetMap = providedKeys.length >= 4;
      for (const id of SPECIAL_ROLE_IDS) {
        if (typeof cfg.enabledRoles[id] === 'boolean') {
          this.enabledRoles[id] = cfg.enabledRoles[id];
        } else if (isFullPresetMap) {
          this.enabledRoles[id] = false;
        }
      }
      this.enableSpecialRoles = SPECIAL_ROLE_IDS.some((id) => this.enabledRoles[id]);
    } else if (typeof cfg.enableSpecialRoles === 'boolean') {
      this.enableSpecialRoles = cfg.enableSpecialRoles;
      this.enabledRoles = createDefaultEnabledRoles(this.enableSpecialRoles);
    }
    if (typeof cfg.shareHostLlmForBots === 'boolean') {
      this.shareHostLlmForBots = cfg.shareHostLlmForBots;
      this.shareHostLlmOwnerId = cfg.shareHostLlmForBots ? (clientId || this.hostId || null) : null;
    }
    if (typeof cfg.isPublic === 'boolean') this.isPublic = cfg.isPublic;
    if (cfg.globalLlmConfig) {
      const g = cfg.globalLlmConfig;
      const nextBaseUrl = String(g.baseUrl || '').trim();
      const baseUrlChanged = Boolean(this.globalLlmConfig.baseUrl && nextBaseUrl !== this.globalLlmConfig.baseUrl);
      this.globalLlmConfig = {
        enabled: Boolean(g.enabled),
        baseUrl: nextBaseUrl,
        model: String(g.model || '').trim(),
        apiKey: g.apiKey !== undefined ? String(g.apiKey).trim() : baseUrlChanged ? '' : this.globalLlmConfig.apiKey
      };
    }
    return true;
  }

  startMatch(nowOrClientId = Date.now(), maybeNow = Date.now()) {
    let now = Date.now();
    if (typeof nowOrClientId === 'string') {
      if (this.hostId && nowOrClientId !== this.hostId) {
        return { ok: false, error: '只有房主可以开启对局' };
      }
      now = maybeNow;
    } else if (typeof nowOrClientId === 'number') {
      now = nowOrClientId;
    }

    this.clearVoteRevealTimers();
    this.meetingBrain.clearPrefetch();
    for (const h of this.humans.values()) {
      h.revealedSpectator = false;
      h.eliminatedChoiceAck = false;
    }
    this.players = [];
    this.bodies = [];
    this.roamChatLog = [];
    this.ghostChat = [];
    this.lightsOut = false;
    this.lightsOutAt = 0;
    this.powerFixProgress = 0;
    this.fireCrisis = null;
    this.lastSabotageAt = now;
    this.doorLocks = new Map();
    this.lastDoorLockAt = now - DOOR_LOCK_COOLDOWN_SEC * 1000;
    this.totalTasksCompleted = 0;
    this.pendingCanadianReport = null;
    this.meeting = null;
    this.meetingHistory = [];
    this.roundNumber = 0;
    this.matchSeq = (this.matchSeq || 0) + 1;
    this.meetingSeq = 0;
    this.ejectResult = null;
    this.summary = null;
    this.allQuotes = [];
    this.matchStartedAt = now;
    this.matchTimeline = [];
    this.actionFrames = [];
    this.lastActionSampleAt = 0;
    this.fullMeetingRecords = [];
    this.commitments = [];

    const activeHumans = [...this.humans.values()].filter((h) => !h.spectator && h.connected);
    const targetTotal = Math.max(activeHumans.length, Math.min(8, Math.max(5, this.totalPlayers)));
    const aiNeeded = Math.max(0, targetTotal - activeHumans.length);

    let idx = 0;
    const usedColors = new Set();
    for (const h of activeHumans) {
      usedColors.add(h.color);
      // Coach Mode: each human owns an autonomous AI fighter powered by their own API & persona!
      const seatNo = idx + 1;
      const fighter = this.createPlayer(
        h.id,
        `${seatNo}号`,
        true,
        h.color,
        h.hat,
        h.persona || PERSONA_PRESETS[0].style,
        idx++,
        h.id,
        h.llmConfig,
        h.name
      );
      this.players.push(fighter);
    }
    for (let i = 0; i < aiNeeded; i++) {
      const cast = AI_CAST[i % AI_CAST.length];
      // Recompute free skins every pass so a skin taken by an earlier AI is never handed out twice.
      const aiColor = !usedColors.has(cast.color)
        ? cast.color
        : PLAYER_COLORS.map((c) => c.hex).find((hex) => !usedColors.has(hex)) || cast.color;
      usedColors.add(aiColor);
      const seatNo = idx + 1;
      this.players.push(
        this.createPlayer(
          `ai_${cast.id}_${i}`,
          `${seatNo}号`,
          true,
          aiColor,
          'none',
          cast.persona,
          idx++,
          null,
          null,
          cast.name
        )
      );
    }

    // Assign iconic Goose Goose Duck roles cleanly (5-6 players max 1 Duck; 7-8 players allow up to 2 Ducks)
    const shuffled = shuffleArray(this.players);
    const maxDucks = this.players.length >= 7 ? 2 : 1;
    const actualDucks = Math.min(this.duckCount, maxDucks);
    let cursor = 0;

    const useSpecial = Boolean(this.enableSpecialRoles);
    const roleOn = (id) => Boolean(useSpecial && this.enabledRoles?.[id]);
    const enabledDuckSpecials = ['morphling', 'demolitionist', 'professional'].filter((id) => roleOn(id));
    let duckPool;
    if (!enabledDuckSpecials.length) {
      duckPool = ['duck', 'duck'];
    } else if (enabledDuckSpecials.length === 1) {
      // Host explicitly chose a single special duck -> guarantee it appears in the match!
      duckPool = [enabledDuckSpecials[0], 'duck'];
    } else {
      duckPool = shuffleArray([...enabledDuckSpecials, 'duck']);
    }
    for (let i = 0; i < actualDucks; i++) {
      shuffled[cursor++].role = duckPool[i % duckPool.length];
    }
    const enabledNeutrals = shuffleArray(['pelican', 'dodo'].filter((id) => roleOn(id)));
    const neutralSlots =
      enabledNeutrals.length && this.players.length >= 5
        ? this.players.length >= 7 && enabledNeutrals.length >= 2
          ? 2
          : 1
        : 0;
    const goodSlots = Math.max(0, shuffled.length - cursor - neutralSlots);
    const goodSpecialCap = goodSlots >= 4 ? goodSlots - 1 : goodSlots;
    const coreGoodSpecials = ['sheriff', 'detective'].filter((id) => roleOn(id));
    const flexGoodSpecials = shuffleArray(['canadian', 'celebrity', 'birdwatcher'].filter((id) => roleOn(id)));
    const goodSpecialQueue = [...coreGoodSpecials, ...flexGoodSpecials].slice(0, goodSpecialCap);
    for (const roleId of goodSpecialQueue) {
      if (cursor < shuffled.length) shuffled[cursor++].role = roleId;
    }
    for (let i = 0; i < neutralSlots && cursor < shuffled.length; i++) {
      shuffled[cursor++].role = enabledNeutrals[i];
    }
    while (cursor < shuffled.length) shuffled[cursor++].role = 'goose';

    this.placeAroundTable();
    this.players.forEach((p, i) => {
      p.lastKillAt = now - KILL_COOLDOWN_SEC * 1000;
      p.lastMorphAt = now - MORPH_COOLDOWN_SEC * 1000;
      p.lastInspectAt = now - INSPECT_COOLDOWN_SEC * 1000;
      p.lastEatAt = now - PELICAN_EAT_COOLDOWN_SEC * 1000;
      p.ai.nextTaskAt = now + 7000 + i * 2500 + Math.random() * 4000;
      initRoundPlaybook(p, this);
    });
    // Record initial frame right as the round begins!
    this.recordActionFrame(now, 'round_start');
    this.phase = 'roam';
    this.roamStartedAt = now;
    this.onEvent({ type: 'match_started' });
    return { ok: true };
  }

  createPlayer(id, name, isAI, color, hat, persona, seed, coachId = null, llmConfig = null, coachName = '') {
    // Pick 6 distinct tasks spread across different rooms so players naturally disperse across the 12-room manor!
    const byRoom = new Map();
    for (const t of shuffleArray(TASKS)) {
      if (!byRoom.has(t.roomId)) byRoom.set(t.roomId, t.id);
    }
    const pickedTasks = [...byRoom.values()].slice(0, 6);

    const p = {
      id,
      name,
      coachName,
      seatNumber: seed + 1,
      isAI,
      coachId,
      llmConfig,
      color,
      hat,
      persona,
      role: 'goose',
      alive: true,
      deathReason: '',
      x: 1000,
      y: 390,
      vx: 0,
      vy: 0,
      facing: 1, // 1 right, -1 left
      tasks: pickedTasks,
      completedTasks: new Set(),
      taskProgress: 0,
      doingTaskId: null,
      manualTaskId: null,
      watchingCamIndex: -1,
      lastKillAt: 0,
      lastVentedAt: 0,
      lastMorphAt: 0,
      lastInspectAt: 0,
      lastEatAt: 0,
      killedThisRound: false,
      inspectedThisRound: false,
      morphSample: null,
      morphMemory: new Map(), // targetId -> { targetId, name, color, hat, progressMs, remembered, rememberedAt }
      morph: null,
      bomb: null,
      swallowedBy: null,
      swallowedIds: [],
      swallowCount: 0,
      // Stable per-match stand-in id shown to others while disguised, so the real seat id never unmasks a Morphling.
      aliasId: `anon_${Math.random().toString(36).slice(2, 10)}`,
      kills: 0,
      clues: [],
      hardClues: [],
      suspectScores: new Map(),
      lastThought: '准备出发探索庄园…',
      statusText: '🧭 观察局势中…',
      meetingsLeft: 1,
      whispersLeft: 1,
      coachWhisper: null,
      bubbleText: '',
      bubbleUntil: 0,
      bubbleSecretDuck: false,
      ai: {
        seed: seed + 1,
        path: [],
        goal: null,
        lastStuckAt: 0,
        lastPos: null,
        lastScanAt: 0,
        roomHistory: ['红毯宴会厅'],
        fleeAfterKillUntil: 0,
        roamTarget: null,
        roamUntil: 0,
        followId: null,
        fakeTaskUntil: 0,
        nextTaskAt: 0,
        observedTaskMap: new Map(),
        pendingShout: null,
        pendingWhisper: null,
        pendingChat: null,
        roamChats: [],
        exposedTo: [],
        heardSound: null,
        lastChatAt: 0,
        chatBusy: false,
        tactical: {
          action: null,
          targetId: null,
          expiresAt: 0,
          busy: false,
          lastAskedAt: 0,
          latencyMs: 0,
          source: ''
        }
      },
      addClue(text, targetName, scoreDelta, at = Date.now(), isHard = false) {
        if (!this.clues.some((c) => c.text === text)) {
          this.clues.push({ text, target: targetName, score: scoreDelta, at });
          if (this.clues.length > 12) this.clues.shift();
        }
        // Hard eyewitness facts (kill / vent / fake-task / sheriff proof) are stored separately so casual sightings NEVER evict them!
        if ((isHard || Math.abs(scoreDelta) >= 65) && !this.hardClues.some((c) => c.text === text)) {
          this.hardClues.push({ text, target: targetName, score: scoreDelta, at });
          if (this.hardClues.length > 8) this.hardClues.shift();
        }
        if (targetName) {
          this.suspectScores.set(targetName, (this.suspectScores.get(targetName) || 0) + scoreDelta);
        }
      },
      getTopHardSuspect(aliveNames = null, minScore = 65) {
        const pool = [...this.hardClues, ...this.clues]
          .filter((c) => c.score >= minScore && c.target && (!aliveNames || aliveNames.includes(c.target)))
          .sort((a, b) => b.score - a.score);
        return pool.length ? pool[0].target : null;
      },
      getTopSuspectName(aliveNames) {
        let best = null;
        let bestScore = 15;
        for (const n of aliveNames) {
          const s = this.suspectScores.get(n) || 0;
          if (s > bestScore) {
            bestScore = s;
            best = n;
          }
        }
        return best;
      },
      getMostTrustedName(aliveNames) {
        let best = null;
        let lowest = -5;
        for (const n of aliveNames) {
          const s = this.suspectScores.get(n) || 0;
          if (s < lowest) {
            lowest = s;
            best = n;
          }
        }
        return best;
      }
    };
    return p;
  }

  placeAroundTable() {
    this.players.forEach((p, i) => {
      const sp = TABLE_SPAWNS[i % TABLE_SPAWNS.length];
      p.x = sp.x;
      p.y = sp.y;
      p.vx = 0;
      p.vy = 0;
      p.doingTaskId = null;
      p.taskProgress = 0;
      p.ai.path = [];
      p.ai.goal = null;
      p.ai.roomHistory = ['红毯宴会厅'];
    });
  }

  clearVoteRevealTimers() {
    if (!this.meeting?.voteRevealTimers?.length) return;
    for (const timer of this.meeting.voteRevealTimers) {
      clearTimeout(timer);
    }
    this.meeting.voteRevealTimers = [];
  }

  returnToLobby(clientId = null) {
    if (clientId && this.hostId && clientId !== this.hostId) return false;
    this.clearVoteRevealTimers();
    this.meetingBrain.clearPrefetch();
    this.matchSeq = (this.matchSeq || 0) + 1;
    this.meetingSeq = 0;
    this.phase = 'lobby';
    this.players = [];
    this.bodies = [];
    this.meeting = null;
    this.meetingHistory = [];
    this.roundNumber = 0;
    this.summary = null;
    this.ejectResult = null;
    this.ghostChat = [];
    this.matchStartedAt = 0;
    this.matchTimeline = [];
    this.actionFrames = [];
    this.lastActionSampleAt = 0;
    this.fullMeetingRecords = [];
    this.commitments = [];
    for (const [id, h] of this.humans.entries()) {
      if (!h.connected) this.humans.delete(id);
      else {
        h.ready = false;
        h.revealedSpectator = false;
        h.eliminatedChoiceAck = false;
      }
    }
    this.ensureHost();
    return true;
  }

  setPlayerBubble(player, text, now = Date.now(), durationMs = 5400, options = {}) {
    player.bubbleText = String(text || '').trim().slice(0, 48);
    player.bubbleUntil = player.bubbleText ? now + durationMs : 0;
    player.bubbleSecretDuck = Boolean(player.bubbleText && options?.secretDuck);
  }

  postRoamChat(speaker, target, text, intent = 'chat', now = Date.now(), isReply = false, replyToId = null, options = {}) {
    if (this.phase !== 'roam' || !speaker?.alive || speaker.swallowedBy) return false;
    const clean = String(text || '').trim().slice(0, 48);
    if (!clean) return false;
    const secretDuck = Boolean(options?.secretDuck && isDuckRole(speaker.role) && (!target || isDuckRole(target.role)));

    this.setPlayerBubble(speaker, clean, now, secretDuck ? 6000 : 5400, { secretDuck });
    const roomName = getRoomAt(speaker.x, speaker.y).name;
    const speakerDisp = secretDuck ? { name: speaker.name, color: speaker.color } : this.getDisplayedIdentity(speaker, now);
    const targetDisp = target
      ? secretDuck
        ? { name: target.name, color: target.color }
        : this.getDisplayedIdentity(target, now)
      : null;
    const entry = {
      id: `rc_${now}_${Math.random().toString(36).slice(2, 5)}`,
      speakerId: speaker.id,
      publicSpeakerId: this.getPublicId(speaker, now),
      speakerName: speakerDisp.name,
      color: speakerDisp.color,
      targetId: target?.id || '',
      publicTargetId: target ? this.getPublicId(target, now) : '',
      targetName: targetDisp?.name || '',
      replyToId: replyToId || null,
      roomName,
      x: Math.round(speaker.x),
      y: Math.round(speaker.y),
      text: clean,
      intent,
      secretDuck,
      time: now
    };
    this.roamChatLog.push(entry);
    if (this.roamChatLog.length > 24) this.roamChatLog.shift();

    const closedDoors = this.getClosedDoors(now);
    const lineForMemory = secretDuck
      ? `[秘密密谋@${roomName}] ${speakerDisp.name}低声对${targetDisp?.name || '队友'}说：“${clean}”`
      : `[在${roomName}] ${speakerDisp.name}对${targetDisp?.name || '周围'}说：“${clean}”`;
    for (const other of this.players) {
      if (!other.alive || other.swallowedBy) continue;
      if (secretDuck && !isDuckRole(other.role)) continue;
      const canHear =
        other.id === speaker.id ||
        (secretDuck && other.id === target?.id) ||
        (dist2D(speaker.x, speaker.y, other.x, other.y) <= ROAM_CHAT_RANGE + 110 &&
          canPlayerSeePoint(other, speaker.x, speaker.y, this.lightsOut, closedDoors));
      if (!canHear) continue;
      if (!other.ai.roamChats) other.ai.roamChats = [];
      other.ai.roamChats.push({ text: lineForMemory, at: now });
      if (other.ai.roamChats.length > 5) other.ai.roamChats.shift();
    }

    if (secretDuck && !isReply) {
      this.recordTimeline('🤫', 'sabotage', `坏鸭 ${speaker.name} 与 ${target?.name || '队友'} 在${roomName}低声密谋：“${clean}”`, roomName, now);
    }

    if (!isReply && target && target.alive && !target.swallowedBy && target.isAI && !target.ai.pendingChat) {
      target.ai.pendingChat = {
        chatId: entry.id,
        fromId: speaker.id,
        fromName: speakerDisp.name,
        text: clean,
        intent,
        roomName,
        secretDuck,
        planRoom: options?.planRoom || '',
        planTarget: options?.planTarget || '',
        replyAt: now + 900 + Math.floor(Math.random() * 500)
      };
    }
    this.onEvent({
      type: 'roam_chat',
      speakerId: speaker.id,
      publicSpeakerId: entry.publicSpeakerId,
      targetId: target?.id || null,
      x: speaker.x,
      y: speaker.y,
      name: speakerDisp.name,
      text: clean,
      secretDuck
    });
    return true;
  }

  getTaskCounts() {
    const geese = this.players.filter((p) => ROLES[p.role].faction === 'goose');
    if (!geese.length) return { done: 0, total: 0 };
    let total = 0;
    let done = 0;
    for (const g of geese) {
      // Official GGD rule: task pool total is FIXED across all Good Geese (dead geese finish remaining tasks as ghosts).
      // Dying NEVER shrinks total or causes dead geese to win by tasks!
      total += g.tasks.length;
      done += g.completedTasks.size;
    }
    return { done, total };
  }

  getTaskProgressRatio() {
    const { done, total } = this.getTaskCounts();
    if (total === 0) return 0;
    return done / total;
  }

  /**
   * Publicly displayed task meter updates ONLY in batches of 4 tasks (or at 100%)
   * so nobody can camp the progress bar to prove/disprove fake tasks!
   */
  getDisplayedTaskProgressRatio() {
    const { done, total } = this.getTaskCounts();
    if (total === 0) return 0;
    if (done >= total) return 1;
    const batchedDone = Math.floor(done / TASK_BAR_BATCH_SIZE) * TASK_BAR_BATCH_SIZE;
    return batchedDone / total;
  }

  canSabotage(now) {
    return !this.lightsOut && !this.fireCrisis && now - this.lastSabotageAt >= SABOTAGE_COOLDOWN_SEC * 1000;
  }

  canDoorLock(now) {
    return now - this.lastDoorLockAt >= DOOR_LOCK_COOLDOWN_SEC * 1000;
  }

  getClosedDoors(now = Date.now()) {
    const active = [];
    for (const [doorId, expiresAt] of this.doorLocks.entries()) {
      if (now >= expiresAt) {
        this.doorLocks.delete(doorId);
        continue;
      }
      const d = DOORS.find((dr) => dr.id === doorId);
      if (d) active.push({ ...d, leftSec: Math.max(1, Math.ceil((expiresAt - now) / 1000)) });
    }
    return active;
  }

  triggerDoorLock(player, now = Date.now()) {
    if (this.phase !== 'roam' || !player.alive || player.swallowedBy || !isDuckRole(player.role) || !this.canDoorLock(now)) {
      return false;
    }
    const unlocked = DOORS.filter((d) => !this.doorLocks.has(d.id));
    if (!unlocked.length) return false;
    const nearest = unlocked.sort(
      (a, b) =>
        dist2D(player.x, player.y, a.x + a.w / 2, a.y + a.h / 2) -
        dist2D(player.x, player.y, b.x + b.w / 2, b.y + b.h / 2)
    )[0];
    const expiresAt = now + DOOR_LOCK_DURATION_SEC * 1000;
    const roomGroup = unlocked.filter((d) => d.roomId === nearest.roomId);
    for (const d of roomGroup) {
      this.doorLocks.set(d.id, expiresAt);
    }
    this.lastDoorLockAt = now;
    const label = roomGroup.length > 1 ? `${nearest.roomName || '房间'}全门(${roomGroup.length}扇)` : nearest.name;
    // Human-like reflex: an innocent player trapped inside the newly slammed room reacts out loud!
    for (const p of this.players) {
      if (!p.alive || p.swallowedBy || isDuckRole(p.role) || p.bubbleText) continue;
      if (getRoomAt(p.x, p.y).id === nearest.roomId) {
        this.setPlayerBubble(p, '🚪 哎门怎么啪地锁了？！屋里谁别过来！！', now, 3400);
        break;
      }
    }
    this.onEvent({
      type: 'door_locked',
      doorId: nearest.id,
      doorIds: roomGroup.map((d) => d.id),
      doorName: label,
      x: nearest.x + nearest.w / 2,
      y: nearest.y + nearest.h / 2
    });
    return true;
  }

  setWatchingCams(clientId, camIndex) {
    const p = this.players.find((pl) => pl.id === clientId && pl.alive);
    if (!p || this.phase !== 'roam') return false;
    const idx = Number(camIndex);
    if (!Number.isInteger(idx) || idx < 0 || idx >= CCTV_CAMERAS.length) {
      p.watchingCamIndex = -1;
      return true;
    }
    // Official rule: CCTV cameras lose power during Lights Out sabotage!
    if (this.lightsOut) {
      p.watchingCamIndex = -1;
      return false;
    }
    if (dist2D(p.x, p.y, SECURITY_DESK.x, SECURITY_DESK.y) > SECURITY_DESK.radius + 40) {
      p.watchingCamIndex = -1;
      return false;
    }
    p.watchingCamIndex = idx;
    return true;
  }

  setHumanVoiceState(clientId, patch = {}) {
    const h = this.humans.get(clientId);
    if (!h) return;
    if (typeof patch.voiceEnabled === 'boolean') h.voiceEnabled = patch.voiceEnabled;
    if (typeof patch.talking === 'boolean') h.talking = patch.talking;
  }

  completePowerFix(clientId, now = Date.now()) {
    const p = this.players.find((pl) => pl.id === clientId && pl.alive);
    if (!p || this.phase !== 'roam' || !this.lightsOut) return false;
    if (dist2D(p.x, p.y, POWER_BOX.x, POWER_BOX.y) > POWER_BOX.radius + 50) return false;
    this.markPowerParticipation(p.id);
    this.lightsOut = false;
    this.lightsOutAt = 0;
    this.powerFixProgress = 0;
    this.fireCrisis = null;
    this.lastSabotageAt = now;
    this.onEvent({ type: 'lights_fixed', by: p.name });
    this.checkWinConditions(now);
    return true;
  }

  triggerLightsOut(player, now) {
    if (!player.alive || player.swallowedBy || !isDuckRole(player.role) || !this.canSabotage(now)) return false;
    this.lightsOut = true;
    this.lightsOutAt = now;
    this.powerFixProgress = 0;
    this.lastSabotageAt = now;
    this.lastSabotageKind = 'lights';
    for (const pl of this.players) pl.watchingCamIndex = -1;
    this.onEvent({ type: 'lights_out', by: player.name });
    this.recordTimeline('⚡', 'sabotage', `${player.name}（${ROLES[player.role].name}）拉闸切断了庄园供电`, '', now);
    this.recordActionFrame(now, 'lights_out');
    return true;
  }

  triggerFireCrisis(player, now = Date.now()) {
    if (this.phase !== 'roam' || !player?.alive || player.swallowedBy || !isDuckRole(player.role) || !this.canSabotage(now)) {
      return false;
    }
    const valves = {};
    for (const v of CRISIS_VALVES) {
      valves[v.id] = { fixed: false, progress: 0, by: '' };
    }
    this.fireCrisis = {
      startedAt: now,
      expiresAt: now + CRISIS_DURATION_SEC * 1000,
      valves
    };
    this.lastSabotageAt = now;
    this.lastSabotageKind = 'fire';
    this.onEvent({ type: 'fire_crisis_started', by: player.name, durationSec: CRISIS_DURATION_SEC });
    this.recordTimeline('🔥', 'sabotage', `${player.name}（${ROLES[player.role].name}）引发了庄园失火危机（双消防阀倒计时 ${CRISIS_DURATION_SEC}s）`, '', now);
    this.recordActionFrame(now, 'fire_crisis');
    return true;
  }

  progressCrisisValve(player, valveId, dt, now = Date.now()) {
    if (!this.fireCrisis || !player?.alive || player.swallowedBy) return false;
    const valveMeta = CRISIS_VALVES.find((v) => v.id === valveId);
    const vState = this.fireCrisis.valves?.[valveId];
    if (!valveMeta || !vState || vState.fixed) return false;
    if (dist2D(player.x, player.y, valveMeta.x, valveMeta.y) > valveMeta.radius + 35) return false;
    vState.progress = Math.min(CRISIS_VALVE_HOLD_SEC, (vState.progress || 0) + dt);
    if (vState.progress >= CRISIS_VALVE_HOLD_SEC) {
      vState.fixed = true;
      vState.by = player.name;
      this.onEvent({ type: 'fire_valve_closed', valveId, roomName: valveMeta.roomName, by: player.name });
      this.recordTimeline('🧯', 'fix', `${player.name}（${ROLES[player.role].name}）关闭了${valveMeta.roomName}的${valveMeta.label}`, valveMeta.roomName, now);
      player.addClue(`我在「${valveMeta.roomName}」亲手关闭了${valveMeta.label}协助救火`, null, 0, now);
      const allFixed = CRISIS_VALVES.every((v) => this.fireCrisis?.valves?.[v.id]?.fixed);
      if (allFixed) {
        this.fireCrisis = null;
        this.lastSabotageAt = now;
        this.onEvent({ type: 'fire_crisis_fixed', by: player.name });
        this.recordTimeline('✅', 'fix', `双消防阀全部关闭，庄园失火危机已解除！`, valveMeta.roomName, now);
        this.checkWinConditions(now);
      }
      return true;
    }
    return false;
  }

  getFireCrisisSnapshot(now = Date.now()) {
    if (!this.fireCrisis) return null;
    return {
      leftSec: Math.max(0, Math.ceil((this.fireCrisis.expiresAt - now) / 1000)),
      valves: CRISIS_VALVES.map((v) => {
        const st = this.fireCrisis.valves?.[v.id] || { fixed: false, progress: 0, by: '' };
        return {
          id: v.id,
          roomName: v.roomName,
          label: v.label,
          x: v.x,
          y: v.y,
          fixed: Boolean(st.fixed),
          progressPct: Number((Math.min(1, (st.progress || 0) / CRISIS_VALVE_HOLD_SEC)).toFixed(2))
        };
      })
    };
  }

  notifyCelebrityDeath(victim, now = Date.now()) {
    if (!victim || victim.role !== 'celebrity') return;
    const sec = Math.max(0, Math.round((now - (this.matchStartedAt || now)) / 1000));
    const timeStr = this.formatElapsedSec(sec);
    const closedDoors = this.getClosedDoors(now);
    for (const p of this.players) {
      if (!p.alive || p.swallowedBy || p.id === victim.id) continue;
      if (ROLES[p.role].faction !== 'goose') continue;
      const nearby = this.players
        .filter(
          (o) =>
            o.alive &&
            !o.swallowedBy &&
            o.id !== p.id &&
            o.id !== victim.id &&
            canPlayerSeePoint(p, o.x, o.y, this.lightsOut, closedDoors)
        )
        .map((o) => this.getDisplayedIdentity(o, now).name);
      const witnessNote = nearby.length ? `，当时我视野内与我同场的活人：${nearby.join('、')}` : '，当时我身旁无人';
      p.addClue(
        `🌟 网红(${victim.name})在 ${timeStr} 刚刚遇害${witnessNote}（网红遇害瞬间可作黄金时间证人！）`,
        null,
        0,
        now,
        true
      );
      for (const n of nearby) {
        p.suspectScores.set(n, (p.suspectScores.get(n) || 0) - 10);
      }
    }
    this.recordTimeline('🌟', 'alert', `网红 ${victim.name} 遇害，所有存活好人瞬间收到了死亡时刻广播！`, '', now);
    this.onEvent({
      type: 'celebrity_died',
      victimId: victim.id,
      victimName: victim.name,
      timeStr
    });
  }

  progressPowerFix(player, dt, now) {
    if (!this.lightsOut || !player.alive) return;
    this.markPowerParticipation(player.id);
    this.powerFixProgress += dt;
    if (this.powerFixProgress >= 2.0) {
      this.lightsOut = false;
      this.lightsOutAt = 0;
      this.powerFixProgress = 0;
      this.lastSabotageAt = now;
      this.onEvent({ type: 'lights_fixed', by: player.name });
      this.recordTimeline('💡', 'fix', `${player.name}（${ROLES[player.role].name}）修好了配电箱恢复供电`, '配电房', now);
      this.checkWinConditions(now);
    }
  }

  progressPlayerTask(player, taskObj, dt, now) {
    if (player.completedTasks.has(taskObj.id)) return;
    player.doingTaskId = taskObj.id;
    player.taskProgress += dt;
    if (player.taskProgress >= TASK_DURATION_SEC) {
      player.completedTasks.add(taskObj.id);
      this.totalTasksCompleted++;
      player.taskProgress = 0;
      player.doingTaskId = null;
      if (player.isAI) {
        // Short breather keeps task victory reachable before Ducks' 24s kill cycle ends every round.
        player.ai.nextTaskAt = now + 7000 + Math.random() * 5000;
      }
      this.onEvent({ type: 'task_done', playerId: player.id, label: taskObj.label });
      this.checkWinConditions(now);
    }
  }

  getDisplayedIdentity(player, now = Date.now()) {
    if (player?.morph && now < player.morph.expiresAt) {
      return {
        name: player.morph.name,
        color: player.morph.color,
        hat: player.morph.hat,
        morphed: true,
        realName: player.name
      };
    }
    return {
      name: player?.name || '',
      color: player?.color || '#fff',
      hat: player?.hat || 'detective',
      morphed: false,
      realName: player?.name || ''
    };
  }

  isDisguised(player, now = Date.now()) {
    return Boolean(this.phase === 'roam' && player?.alive && player.morph && now < player.morph.expiresAt);
  }

  getPublicId(player, now = Date.now()) {
    return this.isDisguised(player, now) ? player.aliasId : player.id;
  }

  isFinalDuel() {
    if (this.phase !== 'roam') return false;
    return this.players.filter((p) => p.alive && !p.swallowedBy).length === 2;
  }

  canPlayerKill(player, now) {
    if (!player.alive || player.swallowedBy || !ROLES[player.role].canKill) return false;
    const lockSec = this.isFinalDuel() ? 3 : OPENING_KILL_LOCK_SEC;
    if (now - this.roamStartedAt < lockSec * 1000) return false;
    return now - player.lastKillAt >= KILL_COOLDOWN_SEC * 1000;
  }

  getRememberedMorphTargets(morphling) {
    if (!morphling || morphling.role !== 'morphling') return [];
    const aliveIds = new Set(
      this.players.filter((p) => p.alive && !p.swallowedBy && p.id !== morphling.id && !isDuckRole(p.role)).map((p) => p.id)
    );
    const list = [];
    if (morphling.morphMemory instanceof Map) {
      for (const entry of morphling.morphMemory.values()) {
        if (entry.remembered && aliveIds.has(entry.targetId)) list.push(entry);
      }
    }
    // Backward compatibility: include manually assigned morphSample if alive and not already in morphMemory
    if (morphling.morphSample && aliveIds.has(morphling.morphSample.targetId)) {
      if (!list.some((e) => e.targetId === morphling.morphSample.targetId)) {
        list.push({ ...morphling.morphSample, remembered: true, rememberedAt: morphling.morphSample.at || 0 });
      }
    } else if (morphling.morphSample && !aliveIds.has(morphling.morphSample.targetId)) {
      morphling.morphSample = list.length ? { ...list[list.length - 1], at: list[list.length - 1].rememberedAt || 0 } : null;
    }
    return list.sort((a, b) => (b.rememberedAt || 0) - (a.rememberedAt || 0));
  }

  updateMorphMemory(morphling, dt, now = Date.now()) {
    if (this.phase !== 'roam' || !morphling?.alive || morphling.swallowedBy || morphling.role !== 'morphling') return;
    if (!(morphling.morphMemory instanceof Map)) morphling.morphMemory = new Map();
    const closedDoors = this.getClosedDoors(now);
    for (const other of this.players) {
      if (!other.alive || other.swallowedBy || other.id === morphling.id || isDuckRole(other.role)) continue;
      const d = dist2D(morphling.x, morphling.y, other.x, other.y);
      if (d > MORPH_REMEMBER_RANGE) continue;
      if (!canPlayerSeePoint(morphling, other.x, other.y, this.lightsOut, closedDoors)) continue;

      let entry = morphling.morphMemory.get(other.id);
      if (!entry) {
        entry = {
          targetId: other.id,
          name: other.name,
          color: other.color,
          hat: other.hat,
          progressMs: 0,
          remembered: false,
          rememberedAt: 0
        };
        morphling.morphMemory.set(other.id, entry);
      }
      if (entry.remembered) continue;
      const mult = d <= 130 ? 1.35 : 1.0;
      entry.progressMs += dt * 1000 * mult;
      if (entry.progressMs >= MORPH_REMEMBER_MS) {
        entry.remembered = true;
        entry.rememberedAt = now;
        morphling.morphSample = {
          targetId: other.id,
          name: other.name,
          color: other.color,
          hat: other.hat,
          at: now
        };
        const total = this.getRememberedMorphTargets(morphling).length;
        morphling.lastThought = `🧠 已记住 ${other.name} 的样貌（共记住 ${total} 人），可躲无人的角落变身嫁祸！`;
      }
    }
  }

  canMorph(player, now, preferredTargetId = null) {
    if (!player.alive || player.swallowedBy || player.role !== 'morphling') return false;
    if (player.morph && now < player.morph.expiresAt) return false;
    if (now - player.lastMorphAt < MORPH_COOLDOWN_SEC * 1000) return false;
    const targets = this.getRememberedMorphTargets(player);
    if (!targets.length) return false;
    if (preferredTargetId) return targets.some((t) => t.targetId === preferredTargetId);
    return true;
  }

  canSampleForMorph(morphling, target, now) {
    if (this.phase !== 'roam' || !morphling?.alive || morphling.swallowedBy || morphling.role !== 'morphling') return false;
    if (!target?.alive || target.swallowedBy || target.id === morphling.id || isDuckRole(target.role)) return false;
    if (dist2D(morphling.x, morphling.y, target.x, target.y) > MORPH_REMEMBER_RANGE) return false;
    return canPlayerSeePoint(morphling, target.x, target.y, this.lightsOut, this.getClosedDoors(now));
  }

  sampleForMorph(morphling, target, now = Date.now()) {
    if (!this.canSampleForMorph(morphling, target, now)) return false;
    if (!(morphling.morphMemory instanceof Map)) morphling.morphMemory = new Map();
    const rec = {
      targetId: target.id,
      name: target.name,
      color: target.color,
      hat: target.hat,
      progressMs: MORPH_REMEMBER_MS,
      remembered: true,
      rememberedAt: now
    };
    morphling.morphMemory.set(target.id, rec);
    morphling.morphSample = {
      targetId: target.id,
      name: target.name,
      color: target.color,
      hat: target.hat,
      at: now
    };
    const total = this.getRememberedMorphTargets(morphling).length;
    morphling.lastThought = `🧠 已记住 ${target.name} 的样貌（共记住 ${total} 人），可躲无人的角落变身嫁祸！`;
    return true;
  }

  activateMorph(morphling, now = Date.now(), preferredTargetId = null) {
    if (this.phase !== 'roam' || !this.canMorph(morphling, now, preferredTargetId)) return false;
    const targets = this.getRememberedMorphTargets(morphling);
    let picked = preferredTargetId ? targets.find((t) => t.targetId === preferredTargetId) : null;
    if (!picked) {
      // Smart default pick: avoid morphing into someone standing right in front of us (prevents twin exposure or killing our own disguise!)
      const closedDoors = this.getClosedDoors(now);
      const nearbyIds = new Set(
        this.players
          .filter(
            (o) =>
              o.alive &&
              !o.swallowedBy &&
              o.id !== morphling.id &&
              dist2D(morphling.x, morphling.y, o.x, o.y) <= 320 &&
              canPlayerSeePoint(morphling, o.x, o.y, this.lightsOut, closedDoors)
          )
          .map((o) => o.id)
      );
      const awayTargets = targets.filter((t) => !nearbyIds.has(t.targetId));
      const pool = awayTargets.length ? awayTargets : targets;
      // Rotate away from last morphed target when multiple faces are remembered so Morphling doesn't only ever copy 1 person!
      const fresh = pool.filter((t) => t.targetId !== morphling.lastMorphedTargetId);
      picked = (fresh.length ? fresh : pool)[0];
    }
    if (!picked) return false;
    morphling.lastMorphedTargetId = picked.targetId;
    morphling.morph = {
      targetId: picked.targetId,
      name: picked.name,
      color: picked.color,
      hat: picked.hat,
      expiresAt: now + MORPH_DURATION_SEC * 1000
    };
    morphling.lastMorphAt = now;
    morphling.lastThought = `🎭 已变身成 ${picked.name}（持续${MORPH_DURATION_SEC}秒），趁现在去嫁祸他人！`;
    const rm = getRoomAt(morphling.x, morphling.y).name;
    this.recordInstantWitnesses('morph_transform', morphling, null, morphling.x, morphling.y, rm, now, {
      fromName: morphling.name,
      toName: picked.name
    });
    this.onEvent({
      type: 'morph_fx',
      playerId: morphling.id,
      disguisedAs: picked.name,
      x: morphling.x,
      y: morphling.y
    });
    this.recordTimeline('🎭', 'morph', `${morphling.name}（变形鸭）变身伪装成了 ${picked.name}`, rm, now);
    this.recordActionFrame(now, 'morph');
    return true;
  }

  canInspect(player, now) {
    if (!player.alive || player.swallowedBy || player.role !== 'detective' || player.inspectedThisRound) return false;
    // Wait until opening kill lock expires so Detective NEVER wastes inspection when nobody could possibly have blood yet!
    if (now - this.roamStartedAt < OPENING_KILL_LOCK_SEC * 1000) return false;
    return now - player.lastInspectAt >= INSPECT_COOLDOWN_SEC * 1000;
  }

  inspectPlayer(detective, target, now = Date.now()) {
    if (this.phase !== 'roam' || !this.canInspect(detective, now)) return false;
    if (!target?.alive || target.swallowedBy || target.id === detective.id) return false;
    if (!isWithinReach(detective, target, 130, this.getClosedDoors(now))) return false;

    detective.inspectedThisRound = true;
    detective.lastInspectAt = now;
    if (detective.ai) {
      if (!detective.ai.inspectedIds) detective.ai.inspectedIds = new Set();
      detective.ai.inspectedIds.add(target.id);
    }
    const disp = this.getDisplayedIdentity(target, now);
    const hasBlood = Boolean(target.killedThisRound);
    if (hasBlood) {
      detective.addClue(
        `🔍 侦探查验实锤：${disp.name} 本轮身上带有血手印（本轮杀过人！）`,
        disp.name,
        100,
        now,
        true
      );
      detective.lastThought = `🩸 查验出 ${disp.name} 身上带血手印！本轮肯定动过刀！`;
    } else {
      detective.addClue(
        `🔍 侦探查验确认：${disp.name} 本轮清白无血迹（本轮没杀过人）`,
        disp.name,
        -30,
        now,
        true
      );
      detective.lastThought = `🟢 查验 ${disp.name} 本轮清白无血迹，暂时可信。`;
    }
    this.onEvent({
      type: 'inspect_fx',
      detectiveId: detective.id,
      targetName: disp.name,
      hasBlood,
      x: target.x,
      y: target.y
    });
    const inspectRoom = getRoomAt(target.x, target.y).name;
    this.recordTimeline(
      '🔍',
      'inspect',
      `${detective.name}（侦探）查验了 ${target.name}（${hasBlood ? '🩸带血手印' : '🟢清白'}）`,
      inspectRoom,
      now
    );
    return { ok: true, hasBlood, targetName: disp.name };
  }

  plantBomb(demo, target, now = Date.now()) {
    if (this.phase !== 'roam' || demo.role !== 'demolitionist' || !this.canPlayerKill(demo, now)) return false;
    if (!target?.alive || target.swallowedBy || target.id === demo.id || isDuckRole(target.role) || target.bomb) {
      return false;
    }
    if (!isWithinReach(demo, target, KILL_RANGE + 12, this.getClosedDoors(now))) return false;

    demo.lastKillAt = now;
    demo.killedThisRound = true;
    const explodesAt = now + BOMB_FUSE_SEC * 1000;
    demo.ai.fleeBombFromId = target.id;
    demo.ai.fleeBombUntil = explodesAt;
    demo.ai.fleeAfterKillUntil = now + 7000;
    const rmPlant = getRoomAt(target.x, target.y).name;
    demo.ai.avoidRoom = { roomName: rmPlant, until: now + 20000 };
    target.bomb = {
      planterId: demo.id,
      planterName: demo.name,
      armedAt: now + 1800,
      armedNotified: false,
      explodesAt,
      lastPassAt: now
    };
    demo.lastThought = `💣 已偷偷给 ${target.name} 装上 ${BOMB_FUSE_SEC} 秒定时炸弹，快撤！`;
    demo.addClue(`【私密行动】我本轮在「${rmPlant}」悄悄给 ${target.name} 装了定时炸弹`, null, 0, now, true);
    this.recordTimeline('💣', 'bomb', `${demo.name}（炸弹王）偷偷给 ${target.name} 埋下了定时炸弹`, rmPlant, now);
    this.onEvent({
      type: 'bomb_planted',
      planterId: demo.id,
      planterName: demo.name,
      targetId: target.id,
      targetName: target.name,
      x: target.x,
      y: target.y
    });
    return true;
  }

  tryPassBomb(holder, target, now = Date.now()) {
    if (
      this.phase !== 'roam' ||
      !holder?.alive ||
      holder.swallowedBy ||
      !holder.bomb ||
      !target?.alive ||
      target.swallowedBy ||
      target.bomb
    ) {
      return false;
    }
    if (holder.id === target.id) return false;
    if (now < holder.bomb.armedAt || now - holder.bomb.lastPassAt < BOMB_PASS_COOLDOWN_MS) return false;
    if (!isWithinReach(holder, target, 98, this.getClosedDoors(now))) return false;

    const rm = getRoomAt(target.x, target.y).name;
    target.bomb = { ...holder.bomb, armedNotified: true, lastPassAt: now, prevHolderId: holder.id };
    holder.bomb = null;
    holder.ai.bombSuspectNames = [];
    holder.ai.fleeBombFromId = target.id;
    holder.ai.fleeBombUntil = target.bomb.explodesAt;
    target.ai.bombSuspectNames = [holder.name];
    target.ai.lastBombShoutAt = now;
    holder.addClue(`💣 在${rm}把身上的定时炸弹传给了 ${target.name}`, null, 0, now);
    target.addClue(`💣 在${rm}被 ${holder.name} 传了定时炸弹（传弹的人也可能是受害好人，真炸弹王是最初悄悄埋弹的人）`, null, 0, now);
    holder.lastThought = `😅 险！成功把定时炸弹传给了 ${target.name}，快跑远点！`;
    target.lastThought = `💣 糟了！${holder.name} 把定时炸弹传到了我身上，快找人传出去！`;
    this.setPlayerBubble(holder, `😅 呼差点炸飞！${target.name}接着，我先溜了！`, now, 2800);
    this.setPlayerBubble(target, `💣 卧槽${holder.name}把雷甩我干嘛！别跑！！`, now, 2800);
    this.recordTimeline('🏃', 'bomb', `${holder.name} 把身上的定时炸弹传给了 ${target.name}`, rm, now);
    // Anyone in direct sightline of the bomb handoff immediately scatters away from the new carrier!
    const closedDoors = this.getClosedDoors(now);
    for (const w of this.players) {
      if (!w.alive || w.swallowedBy || w.id === holder.id || w.id === target.id) continue;
      if (canPlayerSeePoint(w, target.x, target.y, this.lightsOut, closedDoors)) {
        w.ai.fleeBombFromId = target.id;
        w.ai.fleeBombUntil = target.bomb.explodesAt;
        if (!w.ai.lastBombPanicAt || now - w.ai.lastBombPanicAt > 4000) {
          w.ai.lastBombPanicAt = now;
          this.setPlayerBubble(w, `😱 啊！炸弹传给${target.name}了，快散开！！`, now, 3000);
        }
      }
    }
    this.onEvent({
      type: 'bomb_passed',
      fromId: holder.id,
      fromName: holder.name,
      toId: target.id,
      toName: target.name,
      x: target.x,
      y: target.y
    });
    return true;
  }

  stepBombs(now) {
    for (const p of this.players) {
      if (!p.alive || !p.bomb) continue;
      const hostPeli = p.swallowedBy
        ? this.players.find((pl) => pl.id === p.swallowedBy && pl.alive)
        : null;
      // Notify the initial victim ONLY once the 1.8s arming delay finishes (never early, never to bystanders!)
      if (!p.bomb.armedNotified && now >= p.bomb.armedAt) {
        p.bomb.armedNotified = true;
        if (hostPeli) {
          p.lastThought = `💣 糟了！我身上在鹈鹕肚子里响起定时炸弹了，要一起炸飞了！`;
          hostPeli.lastThought = `💣 糟了！肚子里突然传来定时炸弹滴答声，吞到炸弹了！`;
          this.setPlayerBubble(hostPeli, `😱 肚子里怎么响炸弹了！`, now, 3200);
        } else {
          const rmArm = getRoomAt(p.x, p.y).name;
          // Fair 1st-person deduction: recall who brushed right next to us in the last ~4.5s before the bomb started ticking!
          const recentNear = [
            ...new Set(
              (p.ai.closeContacts || [])
                .filter((c) => now - c.at <= 4500 && c.name !== p.name)
                .map((c) => c.name)
            )
          ];
          if (recentNear.length === 1) {
            p.addClue(
              `💣 在${rmArm}身上突然响起定时炸弹！刚贴近过我的只有【${recentNear[0]}】，${recentNear[0]}极可能是埋弹的炸弹王！`,
              recentNear[0],
              38,
              now
            );
          } else if (recentNear.length >= 2) {
            p.addClue(
              `💣 在${rmArm}身上突然响起定时炸弹！刚贴近过我的是【${recentNear.slice(-2).join('、')}】，炸弹王极可能在其中！`,
              null,
              0,
              now
            );
            for (const rn of recentNear.slice(-2)) {
              p.suspectScores.set(rn, (p.suspectScores.get(rn) || 0) + 18);
            }
          } else {
            p.addClue(`💣 在${rmArm}突然发现身上响起了定时炸弹（埋弹的炸弹王刚才就在附近！）`, null, 0, now);
          }
          p.ai.bombSuspectNames = recentNear.slice(-2);
          p.ai.lastBombShoutAt = now;
          p.lastThought = recentNear.length
            ? `💣 卧槽身上响炸弹了！刚贴近过我的是${recentNear.slice(-2).join('、')}，快追上去反手还雷！`
            : `💣 糟了！身上突然绑着定时炸弹，快找人传出去！`;
          const armShout =
            recentNear.length === 1
              ? `💣 卧槽！${recentNear[0]}刚是不是你给我塞的雷？！别跑！！`
              : recentNear.length >= 2
                ? `💣 卧槽身上响炸弹了！${recentNear[0]}、${recentNear[1]}刚谁贴的我？！`
                : `💣 卧槽谁给我塞的定时炸弹？！救命啊！！`;
          this.setPlayerBubble(p, armShout, now, 3200);
          this.onEvent({
            type: 'bomb_armed',
            targetId: p.id,
            targetName: p.name,
            x: p.x,
            y: p.y
          });
        }
      }
      if (now < p.bomb.explodesAt) continue;

      const bomb = p.bomb;
      p.bomb = null;
      p.alive = false;
      p.diedRound = (this.roundNumber || 0) + 1;
      p.watchingCamIndex = -1;
      const blastX = hostPeli ? hostPeli.x : p.x;
      const blastY = hostPeli ? hostPeli.y : p.y;
      const rm = getRoomAt(blastX, blastY).name;
      p.x = blastX;
      p.y = blastY;
      p.swallowedBy = null;
      p.deathReason = hostPeli
        ? `被炸弹王(${bomb.planterName})定时炸弹在鹈鹕(${hostPeli.name})腹中炸飞`
        : `被炸弹王(${bomb.planterName})定时炸弹炸飞`;
      const planter = this.players.find((pl) => pl.id === bomb.planterId);
      if (hostPeli) {
        this.recordTimeline(
          '💥',
          'kill',
          `${bomb.planterName} 埋的定时炸弹在鹈鹕 ${hostPeli.name} 腹中引爆，炸死 ${p.name}（${ROLES[p.role].name}）并与 ${hostPeli.name} 同归于尽！`,
          rm,
          now
        );
      } else {
        this.recordTimeline(
          '💥',
          'kill',
          `${p.name}（${ROLES[p.role].name}）被 ${bomb.planterName} 的定时炸弹炸飞`,
          rm,
          now
        );
      }
      // Hot-potato bombs can drift back to the planter or a Duck mate; those deaths are not kills.
      if (planter && p.id !== planter.id && !isDuckRole(p.role)) {
        planter.kills++;
        planter.killedThisRound = true;
      }

      // Case A: Bomb was passed onto Pelican -> Pelican explodes and frees everyone alive in its belly!
      if (!hostPeli && p.role === 'pelican') {
        this.releaseSwallowed(p, now);
      }

      const body = {
        id: `body_${p.id}_${now}`,
        victimId: p.id,
        victimName: p.name,
        color: p.color,
        cause: 'bomb',
        x: blastX,
        y: blastY,
        roomName: rm
      };
      this.bodies.push(body);
      this.notifyCelebrityDeath(p, now);

      // Case B: Pelican swallowed a bomb carrier -> bomb keeps ticking inside belly and blows up BOTH the carrier AND the Pelican!
      // Any other living bystanders inside the Pelican's belly are released alive when the Pelican explodes.
      if (hostPeli) {
        hostPeli.swallowedIds = (hostPeli.swallowedIds || []).filter((id) => id !== p.id);
        hostPeli.bomb = null;
        hostPeli.alive = false;
        hostPeli.diedRound = (this.roundNumber || 0) + 1;
        hostPeli.watchingCamIndex = -1;
        hostPeli.deathReason = `吞下定时炸弹与${p.name}同归于尽`;
        if (planter && hostPeli.id !== planter.id) {
          planter.kills++;
          planter.killedThisRound = true;
        }
        this.releaseSwallowed(hostPeli, now);
        this.bodies.push({
          id: `body_${hostPeli.id}_${now}`,
          victimId: hostPeli.id,
          victimName: hostPeli.name,
          color: hostPeli.color,
          cause: 'bomb',
          x: blastX + 18,
          y: blastY,
          roomName: rm
        });
        this.onEvent({
          type: 'bomb_exploded',
          victimName: hostPeli.name,
          planterName: bomb.planterName,
          roomName: rm,
          x: blastX + 18,
          y: blastY,
          color: hostPeli.color
        });
      }

      // Canadian trap applies to bombs too: the planter is forced to report 1s later, same as a knife kill.
      if (p.role === 'canadian' && planter?.alive) {
        this.pendingCanadianReport = { killerId: planter.id, body, triggerAt: now + 1000 };
      }
      this.notifyKillSoundListeners(planter || p, p, blastX, blastY, rm, now, true);
      this.onEvent({
        type: 'bomb_exploded',
        victimName: p.name,
        planterName: bomb.planterName,
        roomName: rm,
        x: blastX,
        y: blastY,
        color: p.color
      });
      this.checkWinConditions(now);
    }
  }

  canPelicanEat(pelican, now) {
    if (!pelican.alive || pelican.swallowedBy || pelican.role !== 'pelican') return false;
    const lockSec = this.isFinalDuel() ? 3 : OPENING_KILL_LOCK_SEC;
    if (now - this.roamStartedAt < lockSec * 1000) return false;
    return now - pelican.lastEatAt >= PELICAN_EAT_COOLDOWN_SEC * 1000;
  }

  pelicanSwallow(pelican, target, now = Date.now()) {
    if (this.phase !== 'roam' || !this.canPelicanEat(pelican, now)) return false;
    if (!target?.alive || target.swallowedBy || target.id === pelican.id) return false;
    if (!isWithinReach(pelican, target, KILL_RANGE, this.getClosedDoors(now))) return false;

    pelican.lastEatAt = now;
    pelican.killedThisRound = true;
    target.swallowedBy = pelican.id;
    target.watchingCamIndex = -1;
    target.doingTaskId = null;
    // Official GGD rule: swallowing someone carrying a bomb keeps the bomb ticking inside Pelican's stomach!
    if (!pelican.swallowedIds.includes(target.id)) pelican.swallowedIds.push(target.id);
    pelican.swallowCount = (pelican.swallowCount || 0) + 1;
    const rm = getRoomAt(target.x, target.y).name;
    this.recordTimeline(
      '🦅',
      'swallow',
      `${pelican.name}（鹈鹕）整只吞掉了 ${target.name}（${ROLES[target.role].name}）`,
      rm,
      now
    );
    this.recordInstantWitnesses('pelican_swallow', pelican, target, target.x, target.y, rm, now);
    if (target.bomb && now >= target.bomb.armedAt) {
      pelican.lastThought = `💣 糟了！刚吞进肚子的 ${target.name} 身上绑着正在响的定时炸弹，快炸了！`;
      this.setPlayerBubble(pelican, `😱 糟了！吞到炸弹了！`, now, 3200);
    } else {
      pelican.lastThought = `🦅 美味！已把 ${target.name} 整只吞进肚子，活到开会就消化！`;
    }
    pelican.addClue(`【私密行动】我本轮在「${rm}」亲口吞掉了 ${target.name}`, null, 0, now, true);
    target.lastThought = `😱 我被鹈鹕 ${pelican.name} 吞进肚子里了！希望有人开会前干掉它！`;
    this.onEvent({
      type: 'pelican_swallow',
      pelicanId: pelican.id,
      pelicanName: pelican.name,
      victimId: target.id,
      victimName: target.name,
      roomName: rm,
      x: pelican.x,
      y: pelican.y
    });
    this.checkWinConditions(now);
    // Canadian trap also triggers on Pelican swallow (1s forced auto-report by the Pelican, cancelled if rescued in time!)
    if (this.phase === 'roam' && target.role === 'canadian' && pelican.alive) {
      this.pendingCanadianReport = {
        killerId: pelican.id,
        body: {
          id: `body_${target.id}_${now}`,
          killerId: pelican.id,
          victimId: target.id,
          victimName: target.name,
          color: target.color,
          cause: 'swallow',
          x: target.x,
          y: target.y,
          roomName: rm
        },
        triggerAt: now + 1000
      };
    }
    return true;
  }

  releaseSwallowed(pelican, now = Date.now(), rescuer = null) {
    if (!pelican?.swallowedIds?.length) return { freedIds: [], freedNames: [] };
    if (this.pendingCanadianReport?.killerId === pelican.id) {
      this.pendingCanadianReport = null;
    }
    const freedIds = [];
    const freedNames = [];
    const rm = getRoomAt(pelican.x, pelican.y).name;
    const closedDoors = this.getClosedDoors(now);
    for (const tid of pelican.swallowedIds) {
      const victim = this.players.find((p) => p.id === tid && p.alive && p.swallowedBy === pelican.id);
      if (!victim) continue;
      victim.swallowedBy = null;
      victim.x = pelican.x + (Math.random() - 0.5) * 40;
      victim.y = pelican.y + (Math.random() - 0.5) * 40;
      const sawRescuer =
        rescuer &&
        rescuer.alive &&
        rescuer.id !== victim.id &&
        canPlayerSeePoint(victim, rescuer.x, rescuer.y, this.lightsOut, closedDoors);
      const rescuerDisp = sawRescuer ? this.getDisplayedIdentity(rescuer, now).name : '';
      if (victim.role === 'sheriff' && rescuerDisp && rescuer.role !== 'sheriff') {
        // Only 1 Sheriff exists: if someone else knifed the Pelican while Sheriff was inside its belly, that killer is 100% an armed Duck!
        victim.addClue(
          `🦅 我(警长)刚才被鹈鹕(${pelican.name})整只吞进肚子，在「${rm}」${rescuerDisp}干掉了${pelican.name}把我救出来复活了！场上只有一个警长，带刀的${rescuerDisp}铁坏鸭！`,
          rescuerDisp,
          115,
          now,
          true
        );
      } else if (rescuerDisp && rescuer.role === 'sheriff') {
        victim.addClue(
          `🦅 我刚才被鹈鹕(${pelican.name})整只吞进肚子，幸好在「${rm}」${rescuerDisp}干掉了${pelican.name}把我救出来复活了！（${pelican.name}确定是鹈鹕，不是混刀）`,
          rescuerDisp,
          -45,
          now,
          true
        );
      } else if (rescuerDisp && !isDuckRole(victim.role)) {
        victim.addClue(
          `🦅 我刚才被鹈鹕(${pelican.name})整只吞进肚子，在「${rm}」${rescuerDisp}干掉了${pelican.name}把我救出来复活了！（${pelican.name}确定是鹈鹕，不是混刀；${rescuerDisp}带刀，可能是警长也可能是坏鸭）`,
          null,
          0,
          now,
          true
        );
        victim.suspectScores.set(rescuerDisp, (victim.suspectScores.get(rescuerDisp) || 0) + 12);
      } else {
        victim.addClue(
          `🦅 我刚才被鹈鹕(${pelican.name})整只吞进肚子，幸好在「${rm}」${
            rescuerDisp ? `${rescuerDisp}干掉了` : '有人干掉了'
          }${pelican.name}把我救出来复活了！（${pelican.name}确定是鹈鹕，不是混刀）`,
          null,
          0,
          now,
          true
        );
      }
      victim.lastThought = `🎉 鹈鹕 ${pelican.name} 被干掉了，我从肚子里逃出来复活了！`;
      this.setPlayerBubble(victim, `😮‍💨 死里逃生！刚才被${pelican.name}吞进肚子了！`, now, 4500);
      freedIds.push(victim.id);
      freedNames.push(victim.name);
    }
    if (freedNames.length) {
      this.recordTimeline(
        '🎉',
        'rescue',
        `鹈鹕 ${pelican.name} 倒下，腹中活人脱困复活：${freedNames.join('、')}`,
        rm,
        now
      );
    }
    pelican.swallowedIds = [];
    if (freedNames.length) {
      if (rescuer && rescuer.alive && rescuer.role === 'sheriff') {
        rescuer.addClue(
          `🦅 我(警长)刚才在「${rm}」亲手刀掉了鹈鹕(${pelican.name})，把肚子里的${freedNames.join('、')}救出来复活了！`,
          null,
          0,
          now,
          true
        );
      }
      // If Pelican died without a live kill witness pass (e.g. bomb), still inform visible bystanders
      if (!rescuer) {
        for (const w of this.players) {
          if (!w.alive || w.swallowedBy || w.id === pelican.id || freedIds.includes(w.id)) continue;
          if (!canPlayerSeePoint(w, pelican.x, pelican.y, this.lightsOut, closedDoors)) continue;
          w.addClue(
            `🦅 在「${rm}」亲眼看见${freedNames.join('、')}从${pelican.name}肚子里逃出复活（${pelican.name}确定是鹈鹕，不是混刀！）`,
            null,
            0,
            now,
            true
          );
          this.setPlayerBubble(w, `😮 ${pelican.name}是鹈鹕！${freedNames[0]}从肚子里逃出来了！`, now, 4500);
        }
      }
      this.onEvent({
        type: 'pelican_release',
        pelicanName: pelican.name,
        freedNames,
        x: pelican.x,
        y: pelican.y
      });
    }
    return { freedIds, freedNames };
  }

  recordInstantWitnesses(kind, actor, target, x, y, roomName, now = Date.now(), extra = {}) {
    const closedDoors = this.getClosedDoors(now);
    const witnessedList = [];
    // Morphling disguise! Eyewitnesses genuinely see the morphed disguise identity (e.g. "2号")!
    const actorDisp = this.getDisplayedIdentity(actor, now);
    const freedIds = new Set(extra.pelicanFreedIds || []);
    const freedNames = extra.pelicanFreedNames || [];

    // Detect "人群混刀 (Stack Kill)": multiple living players tightly stacked within 135px of the victim!
    // NEVER count players who just popped out of a dead Pelican's belly as stack-kill suspects!
    const stackPlayers =
      kind === 'duck_kill' && target
        ? this.players.filter(
            (p) =>
              p.alive &&
              !p.swallowedBy &&
              p.id !== target.id &&
              !freedIds.has(p.id) &&
              dist2D(p.x, p.y, x, y) <= 135
          )
        : [];
    const isStackKill = stackPlayers.length >= 2;
    const stackNames = stackPlayers.map((p) => this.getDisplayedIdentity(p, now).name);

    // Remote camera operators can witness an event without appearing at the scene.
    // Freed Pelican belly victims were inside the stomach during the slash and already got first-person rescue memory.
    for (const w of this.players) {
      if (!w.alive || w.swallowedBy || w.id === actor.id || (target && w.id === target.id) || freedIds.has(w.id)) {
        continue;
      }

      let saw =
        canPlayerSeePoint(w, x, y, this.lightsOut, closedDoors) ||
        canPlayerSeePoint(w, actor.x, actor.y, this.lightsOut, closedDoors);
      let viaCam = false;
      if (!saw && !this.lightsOut && w.watchingCamIndex >= 0) {
        const cam = CCTV_CAMERAS[w.watchingCamIndex];
        if (
          cam &&
          dist2D(cam.x, cam.y, x, y) <= cam.radius &&
          isSegmentClear(cam.x, cam.y, x, y, 0, false, closedDoors)
        ) {
          saw = true;
          viaCam = true;
        }
      }
      if (saw) witnessedList.push({ w, viaCam });
    }

    for (const { w, viaCam } of witnessedList) {
      const how = viaCam ? '通过保安室监控亲眼看见' : '当面亲眼看见';
      const coWitnesses = witnessedList
        .filter(item => item.w.id !== w.id && !item.viaCam &&
          (viaCam ? this.canViewerSeeFx(w, item.w.x, item.w.y, now)
            : canPlayerSeePoint(w, item.w.x, item.w.y, this.lightsOut, closedDoors)))
        .map((item) => this.getDisplayedIdentity(item.w, now).name);
      const coText = coWitnesses.length ? `（现场还能看见${coWitnesses.join('、')}，可以询问他们看到了什么）` : '';

      if (kind === 'duck_kill') {
        if (isDuckRole(w.role)) continue;
        const sawDouble = isStackKill
          ? stackPlayers.some((p, i) => p.id !== w.id && stackNames[i] === w.name)
          : actorDisp.name === w.name;
        if (sawDouble) {
          const others = [...new Set(stackNames.filter(name => name !== w.name))];
          const scene = others.length
            ? `有个和我一模一样的人贴在现场，还有${others.join('、')}，我没看清是谁动手`
            : '有人顶着我的样子动手，我没看见对方的真实身份';
          const clue = `${how}${target.name}在「${roomName}」被刀，${scene}${coText}`;
          w.addClue(clue, null, 0, now, true);
          w.lastThought = clue;
        } else if (freedNames.length && !isStackKill) {
          // Witnessed someone kill a Pelican and belly victim(s) pop right out -> NOT a stack-kill!
          if (w.role === 'sheriff') {
            w.addClue(
              `🦅 ${how} ${actorDisp.name} 在「${roomName}」刀死了鹈鹕 ${target.name}，肚子里救出复活了 ${freedNames.join('、')}！我是警长，所以带刀的 ${actorDisp.name} 100%铁坏鸭！${coText}`,
              actorDisp.name,
              120,
              now,
              true
            );
            w.lastThought = `🚨 亲眼看见 ${actorDisp.name} 带刀杀鹈鹕蹦出 ${freedNames.join('、')}！我才是警长，${actorDisp.name}铁坏鸭！`;
          } else {
            w.addClue(
              `🦅 ${how} ${actorDisp.name} 在「${roomName}」刀死了鹈鹕 ${target.name}，肚子里救出复活了 ${freedNames.join('、')}！（${target.name}确定是鹈鹕，不是混刀；${actorDisp.name}带刀，可能是警长也可能是坏鸭）${coText}`,
              null,
              0,
              now,
              true
            );
            w.suspectScores.set(actorDisp.name, (w.suspectScores.get(actorDisp.name) || 0) + 15);
            w.lastThought = `😮 ${target.name}是鹈鹕！${actorDisp.name}刀死它救出了${freedNames.join('、')}，${actorDisp.name}带刀得核实是不是警长！`;
          }
          this.setPlayerBubble(w, `😮 ${target.name}是鹈鹕！${freedNames[0]}从肚子里被救出来了！`, now, 4500);
        } else if (isStackKill) {
          const suspects = stackNames.filter((n) => n !== w.name);
          w.addClue(
            `${how}${target.name}在「${roomName}」遭遇人群混刀！案发瞬间贴在${target.name}身边的只有：${suspects.join('、')}（凶手必在其中，不在场的人绝对清白）${coText}`,
            suspects.length === 1 ? suspects[0] : null,
            suspects.length === 1 ? 120 : 0,
            now,
            true
          );
          for (const sn of suspects) {
            w.suspectScores.set(sn, (w.suspectScores.get(sn) || 0) + (suspects.length === 1 ? 0 : 72));
          }
          w.lastThought = `🚨 ${roomName}发生人群混刀！凶手必在 ${suspects.join('、')} 之中！`;
        } else {
          w.addClue(
            `${how} ${actorDisp.name} 在「${roomName}」当面一刀杀了 ${target.name}（100%铁狼实锤！）${coText}`,
            actorDisp.name,
            120,
            now,
            true
          );
          w.lastThought = `🚨 亲眼看见 ${actorDisp.name} 当面杀了 ${target.name}！立刻报警揭穿！`;
        }
        if (!actorDisp.morphed && actor.ai?.exposedTo && !actor.ai.exposedTo.includes(w.name)) {
          actor.ai.exposedTo.push(w.name);
        }
      } else if (kind === 'pelican_swallow') {
        w.addClue(
          `${how} ${actor.name} 在「${roomName}」张大嘴整只吞掉了 ${target.name}（100%中立鹈鹕实锤！警长快刀掉${actor.name}救人，别急着拍铃消化队友！）${coText}`,
          actor.name,
          115,
          now,
          true
        );
        w.lastThought =
          w.role === 'sheriff'
            ? `🦅 亲眼看见 ${actor.name} 吞了 ${target.name}！千万别拍铃，立刻刀掉 ${actor.name} 救人！`
            : `🦅 亲眼看见 ${actor.name} 把 ${target.name} 一口吞了！快拉开距离防被吞！`;
        this.setPlayerBubble(w, `😱 ${actor.name}把${target.name}整只吞了！`, now, 4500);
        // Smart Pelican reaction: Sheriff immediately hunts Pelican to save belly victim; unarmed Good flees so they aren't eaten next!
        if (ROLES[w.role].faction === 'goose' && w.ai?.tactical) {
          if (w.role === 'sheriff' && this.canPlayerKill(w, now)) {
            w.ai.tactical.action = 'strike';
            w.ai.tactical.targetId = actor.id;
            w.ai.tactical.targetName = actor.name;
            w.ai.tactical.expiresAt = now + 10000;
          } else {
            w.ai.tactical.action = 'avoid';
            w.ai.tactical.targetId = actor.id;
            w.ai.tactical.expiresAt = now + 6500;
          }
        }
      } else if (kind === 'sheriff_kill') {
        if (freedNames.length) {
          w.addClue(
            `🦅 ${how} ${actor.name} 在「${roomName}」刀死了鹈鹕 ${target.name}，肚子里救出复活了 ${freedNames.join('、')}！（${target.name}确定是鹈鹕，不是混刀，${actor.name}带刀救人！）`,
            actor.name,
            -90,
            now,
            true
          );
          this.setPlayerBubble(w, `😮 ${target.name}是鹈鹕！${actor.name}刀死它救出了${freedNames[0]}！`, now, 4500);
        } else {
          w.addClue(
            `${how} ${actor.name} 在「${roomName}」当面拔刀正法了 ${target.name}（100%真警长好人！）`,
            actor.name,
            -90,
            now,
            true
          );
        }
      } else if (kind === 'sheriff_misfire') {
        w.addClue(
          `${how} 警长 ${actor.name} 在「${roomName}」误刀好人 ${target.name} 双双倒地（这是警长误杀同归于尽，不是坏鸭双刀）`,
          null,
          0,
          now,
          true
        );
        this.setPlayerBubble(w, `😱 警长${actor.name}误杀${target.name}双双倒地了！`, now, 4200);
      } else if (kind === 'morph_transform' || kind === 'morph_revert') {
        if (isDuckRole(w.role)) continue;
        const fromName = extra.fromName || actor.name;
        const toName = extra.toName || actor.name;
        const clueText =
          kind === 'morph_transform'
            ? `${how} ${actor.name} 在「${roomName}」当面变身成了 ${toName}（100%铁变形鸭实锤！${toName}是被顶包的！）${coText}`
            : `${how} 伪装成 ${fromName} 的人在「${roomName}」当面解除变身现出真身 ${actor.name}（100%铁变形鸭实锤！）${coText}`;
        w.addClue(clueText, actor.name, 120, now, true);
        w.lastThought =
          kind === 'morph_transform'
            ? `🚨 亲眼看见 ${actor.name} 当面变身成 ${toName}！立刻去拍铃揭穿！`
            : `🚨 亲眼看见假 ${fromName} 当面现原形是 ${actor.name}！立刻去拍铃揭穿！`;
        this.setPlayerBubble(
          w,
          kind === 'morph_transform' ? `😱 ${actor.name}当面变身成${toName}了！` : `😱 假${fromName}现原形是${actor.name}！`,
          now,
          4500
        );
        if (actor.ai?.exposedTo && !actor.ai.exposedTo.includes(w.name)) {
          actor.ai.exposedTo.push(w.name);
        }
        // Immediate tactical reaction: Good witness rushes to ring bell (or Sheriff hunts exposed Morphling!)
        if (ROLES[w.role].faction === 'goose' && w.ai?.tactical) {
          if (w.role === 'sheriff' && this.canPlayerKill(w, now)) {
            w.ai.tactical.action = 'strike';
            w.ai.tactical.targetId = actor.id;
            w.ai.tactical.targetName = actor.name;
            w.ai.tactical.expiresAt = now + 9000;
          } else if (this.canRingEmergencyBell(w, now)) {
            w.ai.tactical.action = 'call_bell';
            w.ai.tactical.roomName = '红毯宴会厅';
            w.ai.tactical.expiresAt = now + 14000;
          }
        }
      } else if (kind === 'vent') {
        if (isDuckRole(w.role)) continue;
        w.addClue(
          `${how} ${actorDisp.name} 在「${roomName}」钻了地下密道（100%铁狼实锤！）${coText}`,
          actorDisp.name,
          105,
          now,
          true
        );
        w.lastThought = `🚨 亲眼抓到 ${actorDisp.name} 在${roomName}钻密道！赶紧开会出${actorDisp.name}！`;
        if (!actorDisp.morphed && actor.ai?.exposedTo && !actor.ai.exposedTo.includes(w.name)) {
          actor.ai.exposedTo.push(w.name);
        }
      }
    }
    return {
      witnessNames: witnessedList.map((item) => item.w.name),
      isStackKill,
      stackNames
    };
  }

  notifyKillSoundListeners(killer, target, x, y, roomName, now = Date.now(), isExplosion = false) {
    const closedDoors = this.getClosedDoors(now);
    const soundRadius = isExplosion ? KILL_SOUND_RANGE + 220 : KILL_SOUND_RANGE;
    for (const listener of this.players) {
      if (!listener.alive || listener.swallowedBy || listener.id === killer.id || (target && listener.id === target.id)) continue;
      const d = dist2D(listener.x, listener.y, x, y);
      if (d > soundRadius) continue;

      // Direct eyewitnesses already saw the crime; listeners out of line-of-sight hear the sound and investigate!
      const alreadySaw =
        canPlayerSeePoint(listener, x, y, this.lightsOut, closedDoors) ||
        canPlayerSeePoint(listener, killer.x, killer.y, this.lightsOut, closedDoors);
      if (alreadySaw && !isExplosion) continue;

      const myRoom = getRoomAt(listener.x, listener.y).name;
      listener.addClue(
        isExplosion
          ? `在${myRoom}听见${roomName}方向传来震耳欲聋的炸弹爆炸巨响`
          : `在${myRoom}听见${roomName}方向传来打斗和惨叫声`,
        null,
        0,
        now
      );
      if (!isDuckRole(listener.role)) {
        listener.ai.heardSound = {
          x,
          y,
          roomName,
          isExplosion,
          at: now,
          expiresAt: now + 9500
        };
        listener.lastThought = isExplosion
          ? `💥 听见${roomName}方向传来炸弹爆炸声，过去看看是谁被炸了！`
          : `🔊 听见${roomName}方向传来惨叫声，准备过去查看尸体！`;
      }
    }
  }

  tryKill(killer, target, now = Date.now()) {
    if (this.phase !== 'roam') return false;
    if (!this.canPlayerKill(killer, now)) return false;
    if (!target || !target.alive || target.swallowedBy || target.id === killer.id) return false;
    if (isDuckRole(killer.role) && isDuckRole(target.role)) return false;
    if (!isWithinReach(killer, target, KILL_RANGE, this.getClosedDoors(now))) return false;

    // Demolitionist plants a timed bomb instead of instant knife slash!
    if (killer.role === 'demolitionist') {
      return this.plantBomb(killer, target, now);
    }

    killer.lastKillAt = now;
    killer.killedThisRound = true;

    // OFFICIAL SHERIFF MISFIRE RULE: Killing an innocent Goose kills BOTH Sheriff and Goose!
    if (killer.role === 'sheriff' && ROLES[target.role].faction === 'goose') {
      const curRound = (this.roundNumber || 0) + 1;
      killer.alive = false;
      killer.diedRound = curRound;
      killer.deathReason = `误杀好人(${target.name})同归于尽`;
      killer.watchingCamIndex = -1;
      target.alive = false;
      target.diedRound = curRound;
      target.deathReason = `被警长(${killer.name})误杀`;
      target.watchingCamIndex = -1;
      const rmK = getRoomAt(killer.x, killer.y).name;
      const rmT = getRoomAt(target.x, target.y).name;
      this.bodies.push(
        {
          id: `body_${killer.id}_${now}`,
          victimId: killer.id,
          victimName: killer.name,
          color: killer.color,
          x: killer.x,
          y: killer.y,
          roomName: rmK
        },
        {
          id: `body_${target.id}_${now}`,
          victimId: target.id,
          victimName: target.name,
          color: target.color,
          x: target.x,
          y: target.y,
          roomName: rmT
        }
      );
      this.recordTimeline(
        '💥',
        'kill',
        `警长 ${killer.name} 误杀好人 ${target.name}（${ROLES[target.role].name}），当场双双淘汰！`,
        rmT,
        now
      );
      this.recordInstantWitnesses('sheriff_misfire', killer, target, target.x, target.y, rmT, now);
      this.notifyCelebrityDeath(target, now);
      this.notifyKillSoundListeners(killer, target, target.x, target.y, rmT, now);
      this.onEvent({
        type: 'sheriff_misfire',
        sheriffName: killer.name,
        targetName: target.name,
        roomName: rmT,
        x: killer.x,
        y: killer.y,
        color: killer.color
      });
      this.checkWinConditions(now);
      return true;
    }

    // Valid elimination -> leaves classic cartoon drumstick body!
    target.alive = false;
    target.diedRound = (this.roundNumber || 0) + 1;
    target.bomb = null;
    target.deathReason = killer.role === 'sheriff' ? `被警长(${killer.name})正法` : `被${ROLES[killer.role].name}(${killer.name})刀杀`;
    target.watchingCamIndex = -1;
    killer.kills++;
    // Official Pelican rule: killing a Pelican releases everyone alive in its belly!
    let pelicanRelease = { freedIds: [], freedNames: [] };
    if (target.role === 'pelican') {
      pelicanRelease = this.releaseSwallowed(target, now, killer);
    }
    const rm = getRoomAt(target.x, target.y).name;
    this.recordTimeline(
      killer.role === 'sheriff' ? '⚔️' : '🔪',
      'kill',
      `${killer.name}（${ROLES[killer.role].name}）${killer.role === 'sheriff' ? '拔刀正法了' : '击杀了'} ${target.name}（${ROLES[target.role].name}）`,
      rm,
      now
    );
    if (isDuckRole(killer.role)) {
      killer.ai.avoidRoom = { roomName: rm, until: now + 22000 };
      killer.addClue(`【私密行动】我本轮在「${rm}」亲自刀杀了 ${target.name}`, null, 0, now, true);
    } else if (killer.role === 'sheriff' && target.role !== 'pelican') {
      killer.addClue(
        `⚔️ 我(警长)本轮在「${rm}」当面拔刀正法了 ${target.name}（我没误杀暴毙，说明 ${target.name} 100% 是坏人或中立且已被我当场除掉！）`,
        null,
        0,
        now,
        true
      );
    }
    const body = {
      id: `body_${target.id}_${now}`,
      killerId: killer.id,
      victimId: target.id,
      victimName: target.name,
      color: target.color,
      hiddenFromGood: killer.role === 'professional',
      x: target.x,
      y: target.y,
      roomName: rm
    };
    this.bodies.push(body);
    this.notifyCelebrityDeath(target, now);
    const witnessInfo = this.recordInstantWitnesses(
      killer.role === 'sheriff' ? 'sheriff_kill' : 'duck_kill',
      killer,
      target,
      target.x,
      target.y,
      rm,
      now,
      { pelicanFreedIds: pelicanRelease.freedIds, pelicanFreedNames: pelicanRelease.freedNames }
    );
    this.notifyKillSoundListeners(killer, target, target.x, target.y, rm, now);
    this.recordActionFrame(now, 'kill', [{ x: Math.round(target.x), y: Math.round(target.y), roomName: rm, label: '打斗惨叫声' }]);
    this.onEvent({
      type: 'kill',
      killerId: killer.id,
      killerName: killer.name,
      victimId: target.id,
      victimName: target.name,
      roomName: rm,
      lightsOut: this.lightsOut,
      witnessNames: witnessInfo.witnessNames,
      isStackKill: witnessInfo.isStackKill,
      stackNames: witnessInfo.stackNames,
      x: target.x,
      y: target.y,
      color: target.color
    });

    // CANADIAN GOOSE TRAP: 1 second later forces the killer themselves to auto-report!
    if (target.role === 'canadian' && killer.alive) {
      this.pendingCanadianReport = {
        killerId: killer.id,
        body,
        triggerAt: now + 1000
      };
    }

    this.checkWinConditions(now);
    return true;
  }

  useVent(player, vent, now = Date.now()) {
    if (this.phase !== 'roam' || !player.alive || player.swallowedBy || !ROLES[player.role].canVent) return false;
    if (dist2D(player.x, player.y, vent.x, vent.y) > VENT_RANGE) return false;
    const dest = VENTS.find((v) => v.id === vent.to);
    if (!dest) return false;
    // Witnesses at entry vent immediately catch the Duck red-handed!
    const wIn = this.recordInstantWitnesses('vent', player, null, vent.x, vent.y, vent.roomName, now);
    player.x = dest.x;
    player.y = dest.y;
    player.lastVentedAt = now;
    player.ai.path = [];
    // Witnesses at exit vent also immediately catch the Duck popping out!
    const wOut = this.recordInstantWitnesses('vent', player, null, dest.x, dest.y, dest.roomName, now);
    this.onEvent({
      type: 'vent',
      playerId: player.id,
      playerName: player.name,
      fromRoom: vent.roomName,
      toRoom: dest.roomName,
      witnessNames: [...new Set([...wIn.witnessNames, ...wOut.witnessNames])],
      x: dest.x,
      y: dest.y
    });
    return true;
  }

  reportBody(reporter, body, now = Date.now(), isCanadianAuto = false) {
    if (this.phase !== 'roam' || !reporter.alive || reporter.swallowedBy) return false;
    this.pendingCanadianReport = null;
    if (!isCanadianAuto && body) {
      const closedDoors = this.getClosedDoors(now);
      for (const other of this.players) {
        if (!other.alive || other.swallowedBy || other.id === reporter.id) continue;
        if (dist2D(reporter.x, reporter.y, other.x, other.y) > 240 || dist2D(other.x, other.y, body.x, body.y) > 260) {
          continue;
        }
        if (isDuckRole(reporter.role) && isDuckRole(other.role)) continue;
        const repSeesOther = canPlayerSeePoint(reporter, other.x, other.y, this.lightsOut, closedDoors);
        const otherSeesRep = canPlayerSeePoint(other, reporter.x, reporter.y, this.lightsOut, closedDoors);
        const pairs = [
          [reporter, other, repSeesOther],
          [other, reporter, otherSeesRep]
        ];
        for (const [viewer, peer, visible] of pairs) {
          if (!visible || !canPlayerSeeBody(viewer, body, this.lightsOut, closedDoors)) continue;
          const alreadyKnowsKill =
            body.killerId === viewer.id ||
            (viewer.hardClues || []).some(
              (c) =>
                c.text.includes(body.victimName) &&
                /当面拔刀正法了|当面杀了|一刀杀了|亲手刀杀|亲手刀掉了/.test(c.text)
            );
          if (alreadyKnowsKill) continue;
          const arrivedTogether =
            (viewer.ai?.coTravelSegment?.get(peer.id)?.steps || 0) >= 1 ||
            Boolean(viewer.ai?.seenOutsideBody?.has(`${peer.id}:${body.id}`));
          if (!arrivedTogether) continue;
          const peerName = this.getDisplayedIdentity(peer, now).name;
          if (peerName === viewer.name) continue;
          const alreadyLogged = viewer.clues.some(
            (c) => c.target === peerName && c.text.includes('共同发现') && c.text.includes(body.victimName)
          );
          if (!alreadyLogged) {
            viewer.addClue(
              `在 ${body.roomName} 和 ${peerName} 一起走过来共同发现了 ${body.victimName} 倒地（${peerName}是跟我一起赶到现场的，不是先守在尸体旁的凶手）`,
              peerName,
              -8,
              now
            );
          }
        }
      }
    }
    const deathCause = body.hiddenFromGood ? 'professional' : body.cause || 'kill';
    this.startMeeting(reporter, 'body', body.victimName, body.roomName, now, isCanadianAuto, deathCause);
    return true;
  }

  canRingEmergencyBell(player, now = Date.now()) {
    if (this.phase !== 'roam' || !player?.alive || player.swallowedBy) return false;
    // Official Goose Goose Duck rule: Cannot call Emergency Meeting during active sabotage or 1v1 Final Duel!
    if (this.lightsOut || this.fireCrisis || this.isFinalDuel()) return false;
    if ((player.meetingsLeft ?? 0) <= 0) return false;
    if (now - this.roamStartedAt < EMERGENCY_COOLDOWN_SEC * 1000) return false;
    return true;
  }

  ringEmergencyBell(player, now = Date.now()) {
    if (!this.canRingEmergencyBell(player, now)) return false;
    if (dist2D(player.x, player.y, BELL_POINT.x, BELL_POINT.y) > BELL_POINT.interactRadius) return false;
    player.meetingsLeft = Math.max(0, (player.meetingsLeft ?? 1) - 1);
    this.startMeeting(player, 'bell', '', '红毯宴会厅', now, false);
    return true;
  }

  startMeeting(reporter, reason, victimName, location, now, canadianTrigger = false, deathCause = 'kill') {
    // Capture the final pre-meeting roam frame BEFORE clearing lights, locks, corpses, disguises, or moving players!
    this.recordActionFrame(now, 'meeting_start');
    this.lightsOut = false;
    this.lightsOutAt = 0;
    this.powerFixProgress = 0;
    this.fireCrisis = null;
    this.doorLocks.clear();
    this.bodies = []; // Clear old bodies once meeting starts
    this.pendingCanadianReport = null;
    const digestedNames = [];
    for (const p of this.players) {
      // Flush each living player's final room into roomHistory before meeting starts so fast reporters never omit the room they just entered!
      if (p.alive && !p.swallowedBy && p.ai?.roomHistory) {
        const finalRoom = getRoomAt(p.x, p.y).name;
        if (p.ai.roomHistory[p.ai.roomHistory.length - 1] !== finalRoom) {
          p.ai.roomHistory.push(finalRoom);
          if (p.ai.roomHistory.length > 12) p.ai.roomHistory.shift();
        }
        if (reason === 'body' && reporter && p.id === reporter.id && location && p.ai.roomHistory[p.ai.roomHistory.length - 1] !== location) {
          p.ai.roomHistory.push(location);
          if (p.ai.roomHistory.length > 12) p.ai.roomHistory.shift();
        }
      }
      // Official Pelican rule: anyone still inside a Pelican's stomach when meeting starts is digested!
      if (p.alive && p.swallowedBy) {
        const peli = this.players.find((pl) => pl.id === p.swallowedBy);
        p.alive = false;
        p.diedRound = (this.roundNumber || 0) + 1;
        p.swallowedBy = null;
        p.deathReason = `被鹈鹕(${peli?.name || ''})吞食消化`;
        digestedNames.push(p.name);
        this.notifyCelebrityDeath(p, now);
        if (peli) peli.kills++;
        this.recordTimeline(
          '🦅',
          'kill',
          `开会结算：鹈鹕 ${peli?.name || ''} 消化了腹中的 ${p.name}（${ROLES[p.role].name}）`,
          '',
          now
        );
      }
      p.swallowedIds = [];
      p.bomb = null; // Unexploded bombs defuse cleanly on meeting!
      p.morph = null; // Morphling drops disguise at Round Table!
      p.watchingCamIndex = -1;
      p.doingTaskId = null;
      p.taskProgress = 0;
      p.bubbleText = '';
      p.bubbleUntil = 0;
      p.bubbleSecretDuck = false;
      p.ai.fleeAfterKillUntil = 0;
      p.ai.pendingChat = null;
      p.ai.heardSound = null;
      p.ai.seenOutsideBody?.clear();
      if (p.ai.tactical) p.ai.tactical.action = null;
    }
    // Check win conditions immediately after Pelican belly digestion so dead 1v1s settle right away without a pointless tie meeting!
    if (this.checkWinConditions(now)) return;
    if (reporter) {
      this.recordTimeline(
        reason === 'body' ? '📣' : '🔔',
        'meeting',
        reason === 'body'
          ? `${reporter.name} 报告了 ${victimName || '一名选手'} 的倒地现场${canadianTrigger ? '（加拿大鹅强制报警）' : ''}`
          : `${reporter.name} 拍响紧急铜铃召开圆桌会议`,
        location || '',
        now
      );
    }
    // Split whispers: every living coach gets 1 fresh meeting whisper even after using their roam whisper!
    for (const p of this.players) {
      if (p.alive) p.whispersLeft = COACH_WHISPERS_PER_ROUND;
    }
    this.phase = 'alert';
    this.phaseEndsAt = now + ALERT_BANNER_MS;

    const alive = this.players.filter((p) => p.alive);
    const repIdx = alive.findIndex((p) => p.id === reporter.id);
    const speakerQueue =
      repIdx >= 0
        ? [...alive.slice(repIdx), ...alive.slice(0, repIdx)].map((p) => p.id)
        : alive.map((p) => p.id);

    this.meetingBrain.clearPrefetch();
    this.roundNumber = (this.roundNumber || 0) + 1;
    this.meetingSeq = (this.meetingSeq || 0) + 1;
    this.meeting = {
      sessionToken: `${this.matchSeq || 0}:${this.meetingSeq}`,
      round: this.roundNumber,
      reason,
      reporterId: reporter.id,
      reporterName: reporter.name,
      reporterColor: reporter.color,
      victimName,
      location,
      deathCause,
      canadianTrigger,
      digestedNames,
      speakerQueue,
      speakerIndex: 0,
      nextSpeakAt: 0,
      humanTurnDeadline: 0,
      aiSpeakingBusy: false,
      liveSpeech: null,
      votingBusy: false,
      transcript: [],
      followUpCount: 0,
      followUpSpokenIds: new Set(),
      inFollowUp: false,
      activeFollowUp: null,
      preDiscussionVotes: new Map(), // Private pre-discussion leaning (never sent live; revealed at settlement!)
      preDiscussionSources: new Map(), // 'rule_estimate' (for LLM seats) | 'local_rule' (for built-in AI)
      voteReasons: new Map(), // voterId -> decision provenance recorded when vote is decided
      votes: new Map(), // voterId -> targetId | 'skip' (revealed votes)
      pendingVotes: new Map(), // voterId -> targetId | 'skip' (authoritative ledger recorded on LLM return)
      aiVotesScheduled: false,
      voteRevealTimers: [],
      humanDoneIds: new Set()
    };

    // Snapshot each living AI's private initial leaning BEFORE anyone speaks (for settlement vote-swing analysis)
    for (const p of alive) {
      if (!p.isAI) continue;
      const aliveOthers = alive.filter((o) => o.id !== p.id).map((o) => o.name);
      const initialTarget = this.meetingBrain.decideLocalVote(p, this, aliveOthers);
      this.meeting.preDiscussionVotes.set(p.id, initialTarget || 'skip');
      this.meeting.preDiscussionSources.set(p.id, this.getPlayerLlmConfig(p) ? 'rule_estimate' : 'local_rule');
    }

    // Speculative alert-phase prefetch: AI #1 starts generating while the 2.6s alarm plays!
    this.prefetchNextRegularSpeaker();

    this.onEvent({
      type: 'meeting_alert',
      reason,
      reporterName: reporter.name,
      victimName,
      location
    });
  }

  /**
   * Speculatively prefetches at most ONE next confirmed regular AI speaker during alarm/reading windows.
   * Free-debate follow-ups are intentionally NOT prefetched here because speaker & target depend on full transcript.
   */
  prefetchNextRegularSpeaker() {
    const m = this.meeting;
    if (!m || (this.phase !== 'alert' && this.phase !== 'discuss')) return null;
    if (m.aiSpeakingBusy || m.inFollowUp) return null;
    const idx = m.speakerIndex || 0;
    if (idx >= m.speakerQueue.length) return null;
    for (let i = idx; i < m.speakerQueue.length; i++) {
      const cand = this.players.find((p) => p.id === m.speakerQueue[i] && p.alive);
      if (!cand) continue;
      if (!cand.isAI) return null;
      this.meetingBrain.prefetchSpeaker(cand, this);
      return cand;
    }
    return null;
  }

  handleHumanMeetingSpeech(clientId, text, now = Date.now()) {
    if (!this.meeting || (this.phase !== 'discuss' && this.phase !== 'vote')) return;
    const p = this.players.find((pl) => pl.id === clientId && pl.alive);
    if (!p) return;
    const clean = String(text || '').trim().slice(0, 80);
    if (!clean) return;
    this.meeting.transcript.push({
      id: `sp_${now}_${Math.random().toString(36).slice(2, 5)}`,
      speakerId: p.id,
      speakerName: p.name,
      color: p.color,
      hat: p.hat,
      text: clean,
      thought: '',
      time: now
    });
    this.onEvent({ type: 'meeting_speech', speakerName: p.name });
  }

  castVote(voterId, targetId, now = Date.now()) {
    if (this.phase !== 'vote' || !this.meeting) return false;
    const voter = this.players.find((p) => p.id === voterId && p.alive);
    if (!voter || this.meeting.votes.has(voterId)) return false;

    const valid =
      targetId === 'skip' || this.players.some((p) => p.id === targetId && p.alive);
    this.meeting.votes.set(voterId, valid ? targetId : 'skip');
    this.onEvent({ type: 'vote_cast', voterId });

    // End voting early once every living player has voted
    const aliveCount = this.players.filter((p) => p.alive).length;
    if (this.meeting.votes.size >= aliveCount) {
      this.tallyVotesAndEject(now);
    }
    return true;
  }

  tallyVotesAndEject(now) {
    if (this.phase !== 'vote' || !this.meeting) return;
    this.clearVoteRevealTimers();
    if (this.meeting?.pendingVotes?.size) {
      for (const [voterId, targetId] of this.meeting.pendingVotes.entries()) {
        if (this.meeting.votes.has(voterId)) continue;
        const voter = this.players.find((p) => p.id === voterId && p.alive);
        if (!voter) continue;
        const valid = targetId === 'skip' || this.players.some((p) => p.id === targetId && p.alive);
        this.meeting.votes.set(voterId, valid ? targetId : 'skip');
      }
    }
    // Deadline fallback: when AI voting was scheduled, any living AI whose model never returned still casts its deterministic local vote.
    if (this.meeting?.aiVotesScheduled) {
      for (const voter of this.players) {
        if (!voter.alive || !voter.isAI || this.meeting.votes.has(voter.id)) continue;
        const aliveOthers = this.players.filter((p) => p.alive && p.id !== voter.id).map((p) => p.name);
        const detailed = this.meetingBrain.decideLocalVoteDetailed
          ? this.meetingBrain.decideLocalVoteDetailed(voter, this, aliveOthers)
          : { targetName: this.meetingBrain.decideLocalVote(voter, this, aliveOthers), reasonMeta: null };
        const target = this.players.find((p) => p.alive && p.name === detailed.targetName);
        this.meeting.votes.set(voter.id, target ? target.id : 'skip');
        if (detailed.reasonMeta) this.meeting.voteReasons?.set(voter.id, detailed.reasonMeta);
      }
    }
    const counts = new Map();
    for (const target of this.meeting.votes.values()) {
      counts.set(target, (counts.get(target) || 0) + 1);
    }

    let topTarget = 'skip';
    let topVotes = 0;
    let tied = false;
    for (const [target, cnt] of counts.entries()) {
      if (cnt > topVotes) {
        topVotes = cnt;
        topTarget = target;
        tied = false;
      } else if (cnt === topVotes && cnt > 0) {
        tied = true;
      }
    }

    const voteTotals = [...counts.entries()]
      .filter(([, cnt]) => cnt > 0)
      .map(([targetId, count]) => {
        const t = this.players.find((p) => p.id === targetId);
        return {
          targetId,
          targetName: targetId === 'skip' ? '弃票' : t?.name || '',
          targetColor: targetId === 'skip' ? '#a8a29e' : t?.color || '#fcd34d',
          count
        };
      })
      .sort((a, b) => b.count - a.count);

    const voteBreakdown = [...this.meeting.votes.entries()].map(([voterId, targetId]) => {
      const v = this.players.find((p) => p.id === voterId);
      const t = this.players.find((p) => p.id === targetId);
      return {
        voterId,
        voterName: v?.name || '',
        voterColor: v?.color || '#fff',
        targetId,
        targetName: targetId === 'skip' ? '弃票' : t?.name || ''
      };
    });

    // Compare private pre-discussion leaning vs final vote -> highlight ONLY genuine vote swings!
    // Attach causal `catalyst` ONLY when the recorded decision provenance actually proves a speech or executed whisper drove the vote.
    const voteSwings = [];
    const secNow = Math.max(0, Math.round((now - (this.matchStartedAt || now)) / 1000));
    const timeNow = this.formatElapsedSec(secNow);
    const transcriptList = this.meeting.transcript || [];
    const aliveNameList = this.players.filter((p) => p.alive).map((p) => p.name);
    for (const vb of voteBreakdown) {
      const preRaw = this.meeting.preDiscussionVotes?.get(vb.voterId);
      if (!preRaw) continue;
      const fromName = preRaw === 'skip' ? '弃票' : preRaw;
      const toName = vb.targetName || '弃票';
      if (fromName === toName) continue;

      const preSource = this.meeting.preDiscussionSources?.get(vb.voterId) || 'local_rule';
      const meta = this.meeting.voteReasons?.get(vb.voterId) || null;
      const voter = this.players.find((p) => p.id === vb.voterId);
      let catalyst = null;

      if (meta?.kind === 'coach_whisper') {
        const matchesPush = meta.mode === 'push' && meta.targetName === toName;
        const matchesSkip = meta.mode === 'skip' && toName === '弃票';
        if (matchesPush || matchesSkip) {
          catalyst = { kind: 'coach_whisper', speakerName: '教练耳麦密令', text: meta.text };
        }
      } else if (meta?.kind === 'coach_whisper_avoid' && meta.avoided === fromName && toName !== fromName) {
        catalyst = { kind: 'coach_whisper', speakerName: '教练耳麦密令（避投）', text: meta.text };
      } else if (meta?.kind === 'speech' && meta.speakerName && meta.text) {
        catalyst = { kind: 'speech', speakerName: meta.speakerName, text: meta.text };
      } else if (!meta && voter?.coachWhisper?.scope === 'meeting') {
        // Fallback ONLY for structured executed whisper directives (never misread "别投2号" as pushing 2号!)
        const hint = parseCoachVoteHint(voter.coachWhisper, aliveNameList.filter((n) => n !== voter.name));
        if ((hint.pushTarget && hint.pushTarget === toName) || (hint.forceSkip && toName === '弃票')) {
          catalyst = { kind: 'coach_whisper', speakerName: '教练耳麦密令', text: voter.coachWhisper.text };
        } else if (hint.avoidTarget && hint.avoidTarget === fromName && toName !== fromName) {
          catalyst = { kind: 'coach_whisper', speakerName: '教练耳麦密令（避投）', text: voter.coachWhisper.text };
        }
      }

      // Neutral side-by-side reference speeches (for viewer fact-checking ONLY, never labeled as cause!)
      const relatedSpeeches = [];
      if (!catalyst && toName !== '弃票') {
        for (const entry of transcriptList) {
          if (entry.speakerId === vb.voterId) continue;
          const weight = extractAccusedTargets(entry.text, [toName]).get(toName) || 0;
          if (weight >= 20) {
            relatedSpeeches.push({ speakerName: entry.speakerName, text: entry.text });
            if (relatedSpeeches.length >= 2) break;
          }
        }
      }

      voteSwings.push({
        voterName: vb.voterName,
        voterColor: vb.voterColor,
        fromName,
        toName,
        preSource,
        catalyst,
        relatedSpeeches,
        sec: secNow,
        time: timeNow
      });
    }

    const meetingRecord = {
      round: this.meeting.round || this.roundNumber || 1,
      reason: this.meeting.reason,
      reporterName: this.meeting.reporterName,
      victimName: this.meeting.victimName,
      location: this.meeting.location,
      transcript: transcriptList.map((t) => ({
        id: t.id,
        round: this.meeting.round || this.roundNumber || 1,
        speakerId: t.speakerId,
        speakerName: t.speakerName,
        color: t.color,
        roleName: t.roleName || '',
        text: t.text,
        thought: t.thought || '',
        isFollowUp: Boolean(t.isFollowUp),
        replyToName: t.replyToName || '',
        source: t.source || 'local'
      })),
      voteTotals,
      voteBreakdown,
      voteSwings,
      ejectTitle: ''
    };
    this.fullMeetingRecords.push(meetingRecord);

    if (tied || topTarget === 'skip' || topVotes === 0) {
      this.ejectResult = {
        ejected: false,
        title: tied ? '平票！无人被放逐' : '多数弃票！无人被放逐',
        subtitle: '庄园的阴影仍在蔓延…',
        voteTotals,
        voteBreakdown
      };
      meetingRecord.ejectTitle = this.ejectResult.title;
      this.phase = 'eject';
      this.phaseEndsAt = now + EJECT_DURATION_MS;
      this.recordTimeline('⚖️', 'vote', `圆桌投票：${tied ? '平票' : '多数弃票'}，无人被放逐`, '红毯圆桌', now);
      recordRoundMemory(this, this.ejectResult);
      this.onEvent({ type: 'eject_result', result: this.ejectResult });
      return;
    }

    const victim = this.players.find((p) => p.id === topTarget);
    if (victim) {
      victim.alive = false;
      victim.diedRound = this.roundNumber || 1;
      victim.deathReason = '圆桌投票放逐';
      const isDodoWin = victim.role === 'dodo';
      const willSettleNow = isDodoWin || this.isMatchAlreadyDecided();
      this.ejectResult = {
        ejected: true,
        willSettleNow,
        victimId: victim.id,
        victimName: victim.name,
        victimColor: victim.color,
        // Official hidden-identity ejection rule: NEVER reveal ejected player's role mid-match (only Dodo solo-win ends immediately!)
        roleName: isDodoWin ? ROLES.dodo.name : '',
        roleId: isDodoWin ? 'dodo' : 'unknown',
        title: `${victim.name} 被放逐出庄园！`,
        subtitle: isDodoWin
          ? `🤡 完了！！${victim.name} 居然是【呆呆鸟】！全场被戏耍，呆呆鸟单人独赢！`
          : willSettleNow
            ? '胜负已定，即将揭晓全员真实身份…'
            : '真实身份暂不公布，对局结束时统一揭晓…',
        voteTotals,
        voteBreakdown
      };
      meetingRecord.ejectTitle = this.ejectResult.title;
      this.phase = 'eject';
      this.phaseEndsAt = now + (willSettleNow && !isDodoWin ? 2200 : EJECT_DURATION_MS);
      this.recordTimeline(
        '🚪',
        'eject',
        `圆桌投票放逐了 ${victim.name}（${ROLES[victim.role].name}）${isDodoWin ? ' — 呆呆鸟截胡独赢！' : ''}`,
        '红毯圆桌',
        now
      );
      recordRoundMemory(this, this.ejectResult);
      this.onEvent({ type: 'eject_result', result: this.ejectResult });

      // DODO SOLO WIN CHECK!
      if (isDodoWin) {
        // ejectResult is broadcast in every snapshot: never embed the full player (it carries llmConfig.apiKey).
        this.ejectResult.dodoWinner = { id: victim.id, name: victim.name };
      }
    }
  }

  movePlayer(player, vx, vy, dt, now = Date.now()) {
    const oldX = player.x;
    const oldY = player.y;
    const closedDoors = this.getClosedDoors(now);
    const res = resolveWallCollision(oldX + vx * dt, oldY + vy * dt, PLAYER_RADIUS, closedDoors);
    player.x = res.x;
    player.y = res.y;
    player.vx = dt > 0 ? (player.x - oldX) / dt : 0;
    player.vy = dt > 0 ? (player.y - oldY) / dt : 0;
    if (Math.abs(player.vx) > 28) player.facing = player.vx > 0 ? 1 : -1;
  }

  step(dt, now = Date.now()) {
    if (this.phase === 'lobby' || this.phase === 'ended') return;

    // Expire humans who disconnected longer than the 45s reconnect grace period
    for (const [id, h] of this.humans.entries()) {
      if (!h.connected && h.disconnectedAt && now - h.disconnectedAt >= RECONNECT_GRACE_MS) {
        this.removeHuman(id);
      }
    }
    if (this.phase === 'ended') return;

    if (this.phase === 'alert') {
      if (now >= this.phaseEndsAt) {
        this.phase = 'discuss';
        this.meeting.nextSpeakAt = now + 500;
      }
      return;
    }

    if (this.phase === 'discuss') {
      this.stepDiscussion(now);
      return;
    }

    if (this.phase === 'vote') {
      if (now >= this.phaseEndsAt) {
        this.tallyVotesAndEject(now);
      }
      return;
    }

    if (this.phase === 'eject') {
      if (now >= this.phaseEndsAt) {
        if (this.ejectResult?.dodoWinner) {
          this.finishMatch(
            'dodo',
            `呆呆鸟【${this.ejectResult.dodoWinner.name}】成功骗取全场放逐票，单人截胡获胜！`,
            now
          );
          return;
        }
        if (!this.checkWinConditions(now)) {
          this.placeAroundTable();
          this.phase = 'roam';
          this.roamStartedAt = now;
          const livingNames = new Set(this.players.filter((pl) => pl.alive).map((pl) => pl.name));
          const duelCd = livingNames.size <= 2 ? 4 : 12;
          this.players.forEach((p, i) => {
            p.lastKillAt = now - (KILL_COOLDOWN_SEC - duelCd) * 1000;
            p.lastEatAt = now - (PELICAN_EAT_COOLDOWN_SEC - duelCd) * 1000;
            // Reset per-round clues, sightings & detective flags so dead players from Round 1 NEVER leak into Round 2!
            p.clues = [];
            p.hardClues = (p.hardClues || []).filter(
              (c) =>
                !/同屏亲眼看见两个|假冒我|冒充.*变形鸭|当面拔刀正法了|亲手刀掉了鹈鹕/.test(c.text) &&
                (!c.target || livingNames.has(c.target))
            );
            p.killedThisRound = false;
            p.inspectedThisRound = false;
            p.morph = null;
            if (p.morphSample && !livingNames.has(p.morphSample.name)) p.morphSample = null;
            p.bomb = null;
            p.ai.fleeBombUntil = 0;
            p.ai.fleeBombFromId = null;
            p.ai.sightings = [];
            p.ai.roomHistory = ['红毯宴会厅'];
            p.ai.coTravelCounts = new Map();
            p.ai.coTravelSegment = new Map();
            p.ai.chattedWithAt = new Map();
            p.ai.spottedFakeOf = new Set();
            p.ai.lastTwinAlertAt = 0;
            p.ai.closeContacts = [];
            p.ai.lastRoamIntent = '';
            p.ai.nextTaskAt = now + 8000 + i * 2500;
            // A round is one roam + its meeting: refresh the coach whisper and drop last round's order.
            p.whispersLeft = COACH_WHISPERS_PER_ROUND;
            p.coachWhisper = null;
            p.ai.pendingWhisper = null;
            initRoundPlaybook(p, this);
          });

          // 3-player endgame realization: if ejecting someone didn't end the match and only 3 players remain,
          // every Good player immediately realizes "we mis-ejected / the last killer is one of the other 2!"
          if (livingNames.size === 3) {
            const lastHist = this.meetingHistory?.at(-1);
            const lastEjected = lastHist?.ejectedVictim || '';
            const lastPushers = lastHist?.ejectedPushers || [];
            for (const p of this.players) {
              if (!p.alive || ROLES[p.role].faction !== 'goose') continue;
              const otherPushers = lastPushers.filter((n) => livingNames.has(n) && n !== p.name);
              const iHadHardProofOnEjected = lastEjected && p.ai.provenEjectedName === lastEjected;
              const primaryPusher = iHadHardProofOnEjected ? '' : otherPushers[0] || '';
              if (!p.ai.roundMemory) p.ai.roundMemory = [];
              if (lastEjected) {
                const mem = primaryPusher
                  ? `🚨 3人决胜轮：上轮放逐了 ${lastEjected} 游戏仍没结束。要再核对主推他的 ${otherPushers.join('、')} 有什么证据。`
                  : `🚨 3人决胜轮：上轮放逐了 ${lastEjected} 游戏仍没结束，场上还有威胁，千万别落单！`;
                p.ai.roundMemory.push(mem);
                p.addClue(mem, primaryPusher || null, primaryPusher ? 28 : 0, now);
                p.lastThought = primaryPusher
                  ? `😱 投了${lastEjected}游戏居然没结束！上轮可能投错了，带头推${lastEjected}的${primaryPusher}最可疑！`
                  : `😱 投了${lastEjected}游戏还没结束！只剩3个人了，场上还有威胁，千万别落单！`;
                this.setPlayerBubble(
                  p,
                  primaryPusher
                    ? `😱 投了${lastEjected}还没结束！带头推他的${primaryPusher}最可疑！`
                    : `😱 投了${lastEjected}还没结束！只剩3人了别落单！`,
                  now,
                  5200
                );
              } else {
                p.lastThought = '😱 只剩3个人了，另外两人里至少有一个能威胁好人，千万别落单！';
                this.setPlayerBubble(p, '😱 只剩3人了！还有危险，别落单！', now, 4800);
              }
            }
          }

          this.onEvent({ type: 'roam_resumed' });
        }
      }
      return;
    }

    // ROAM PHASE
    if (this.fireCrisis && now >= this.fireCrisis.expiresAt) {
      this.fireCrisis = null;
      this.finishMatch('duck', '庄园失火危机倒计时归零仍未扑灭，坏鸭阵营掌控庄园获胜！', now);
      return;
    }

    if (this.lightsOut && this.lightsOutAt > 0 && now - this.lightsOutAt >= LIGHTS_AUTO_RESTORE_SEC * 1000) {
      this.lightsOut = false;
      this.lightsOutAt = 0;
      this.powerFixProgress = 0;
      this.lastSabotageAt = now;
      this.onEvent({ type: 'lights_fixed', by: '备用发电机' });
    }

    // Professional Killer hidden bodies: Good players cannot see them, but stepping directly over one triggers auto-report!
    const hiddenBodies = this.bodies.filter((b) => b.hiddenFromGood);
    if (hiddenBodies.length) {
      const closedDoors = this.getClosedDoors(now);
      for (const p of this.players) {
        if (!p.alive || p.swallowedBy || ROLES[p.role].faction !== 'goose') continue;
        const stepped = hiddenBodies.find((b) => isWithinReach(p, b, HIDDEN_BODY_STEP_RANGE, closedDoors));
        if (stepped) {
          this.reportBody(p, stepped, now, false);
          return;
        }
      }
    }

    if (this.pendingCanadianReport && now >= this.pendingCanadianReport.triggerAt) {
      const killer = this.players.find((p) => p.id === this.pendingCanadianReport.killerId && p.alive);
      const body = this.pendingCanadianReport.body;
      this.pendingCanadianReport = null;
      if (killer) {
        this.reportBody(killer, body, now, true);
        return;
      }
    }

    this.stepBombs(now);
    if (this.phase === 'ended') return;

    for (const p of this.players) {
      if (p.morph && now >= p.morph.expiresAt) {
        const fromName = p.morph.name;
        p.morph = null;
        if (p.alive && !p.swallowedBy) {
          const rm = getRoomAt(p.x, p.y).name;
          this.recordInstantWitnesses('morph_revert', p, null, p.x, p.y, rm, now, {
            fromName,
            toName: p.name
          });
        }
      }
      if (!p.alive) {
        if (ROLES[p.role].faction === 'goose') {
          this.stepGhostTasks(p, dt, now);
        }
        continue;
      }
      if (p.role === 'morphling' && !p.swallowedBy) {
        this.updateMorphMemory(p, dt, now);
      }
      // Swallowed players stay safely inside the living Pelican's belly until meeting or Pelican death!
      if (p.swallowedBy) {
        const peli = this.players.find((pl) => pl.id === p.swallowedBy && pl.alive);
        if (peli) {
          p.x = peli.x;
          p.y = peli.y;
          p.vx = 0;
          p.vy = 0;
        } else {
          p.swallowedBy = null;
        }
        continue;
      }
      p.vx = 0;
      p.vy = 0;
      if (p.isAI) {
        stepAIRoam(p, this, dt, now);
      } else {
        this.stepHumanRoam(p, dt, now);
      }
    }

    const freePlayers = this.players.filter((p) => p.alive && !p.swallowedBy);
    resolveBodyCollisions(freePlayers, PLAYER_RADIUS, this.getClosedDoors(now));
    this.stepCommitments(now);
    if (!this.lastActionSampleAt || now - this.lastActionSampleAt >= 1500) {
      this.recordActionFrame(now);
    }
    this.checkWinConditions(now);
  }

  /**
   * Official GGD ghost rule: eliminated Good Geese can float through walls to finish remaining tasks!
   */
  stepGhostTasks(p, dt, now) {
    if (now < (p.ai.nextTaskAt || 0)) return;
    const pendingId = p.tasks.find((id) => !p.completedTasks.has(id));
    if (!pendingId) return;
    const taskObj = TASKS.find((t) => t.id === pendingId);
    if (!taskObj) return;
    const dx = taskObj.x - p.x;
    const dy = taskObj.y - p.y;
    const d = Math.hypot(dx, dy);
    if (d <= TASK_RANGE - 10) {
      this.progressPlayerTask(p, taskObj, dt * 0.2, now);
      return;
    }
    const spd = PLAYER_SPEED * 0.72;
    p.x += (dx / d) * spd * dt;
    p.y += (dy / d) * spd * dt;
    p.facing = dx >= 0 ? 1 : -1;
  }

  stepHumanRoam(p, dt, now) {
    const h = this.humans.get(p.id);
    if (!h) return;
    const { mx, my, interact } = h.input;
    const len = Math.hypot(mx || 0, my || 0);
    if (len > 0.05) {
      this.movePlayer(p, ((mx || 0) / len) * PLAYER_SPEED, ((my || 0) / len) * PLAYER_SPEED, dt, now);
      if (p.watchingCamIndex >= 0 && dist2D(p.x, p.y, SECURITY_DESK.x, SECURITY_DESK.y) > SECURITY_DESK.radius + 45) {
        p.watchingCamIndex = -1;
      }
    }

    p.doingTaskId = p.manualTaskId || null;
    if (interact) {
      if (this.lightsOut && dist2D(p.x, p.y, POWER_BOX.x, POWER_BOX.y) <= POWER_BOX.radius) {
        this.progressPowerFix(p, dt, now);
        return;
      }
      for (const tId of p.tasks) {
        if (p.completedTasks.has(tId)) continue;
        const taskObj = TASKS.find((t) => t.id === tId);
        if (taskObj && dist2D(p.x, p.y, taskObj.x, taskObj.y) <= TASK_RANGE) {
          if (ROLES[p.role].faction === 'goose') {
            this.progressPlayerTask(p, taskObj, dt, now);
          } else {
            p.doingTaskId = taskObj.id; // Duck/Dodo fake task visual
          }
          break;
        }
      }
    } else {
      p.taskProgress = 0;
    }
  }

  stepDiscussion(now) {
    const m = this.meeting;
    if (!m || m.aiSpeakingBusy || now < m.nextSpeakAt) return;
    const sessionToken = m.sessionToken || '';

    if (m.speakerIndex >= m.speakerQueue.length) {
      // Opening statements complete -> bounded free debate (max 3 follow-ups total, max 1 per player)
      const nextFollowUp = selectNextFollowUpSpeaker(m, this);
      if (!nextFollowUp) {
        m.inFollowUp = false;
        m.activeFollowUp = null;
        this.phase = 'vote';
        this.phaseEndsAt = now + VOTE_DURATION_SEC * 1000;
        this.onEvent({ type: 'vote_started' });
        this.scheduleAIVotes(now);
        return;
      }

      const speaker = nextFollowUp.player;
      m.inFollowUp = true;
      m.activeFollowUp = nextFollowUp;
      m.followUpSpokenIds.add(speaker.id);
      m.followUpCount = (m.followUpCount || 0) + 1;
      m.aiSpeakingBusy = true;
      m.liveSpeech = {
        speakerId: speaker.id,
        speakerName: speaker.name,
        color: speaker.color,
        text: '',
        isFollowUp: true,
        replyToName: nextFollowUp.fromName || ''
      };
      this.meetingBrain
        .generateSpeechStream(
          speaker,
          this,
          (partial) => {
            if (
              this.phase === 'discuss' &&
              this.meeting === m &&
              m.sessionToken === sessionToken &&
              m.liveSpeech?.speakerId === speaker.id
            ) {
              m.liveSpeech.text = partial;
            }
          },
          { followUp: nextFollowUp }
        )
        .then((res) => {
          if (this.phase !== 'discuss' || this.meeting !== m || m.sessionToken !== sessionToken) return;
          m.aiSpeakingBusy = false;
          m.liveSpeech = null;
          m.activeFollowUp = null;
          speaker.lastThought = res.thought;
          if (res.source === 'llm') this.recordStrategyNote(speaker, res.thought, m.round || 1);
          const entry = {
            id: `sp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
            speakerId: speaker.id,
            speakerName: speaker.name,
            color: speaker.color,
            hat: speaker.hat,
            text: res.speech,
            thought: res.thought,
            roleName: ROLES[speaker.role].name,
            latencyMs: res.latencyMs || 0,
            source: res.source || 'local',
            isFollowUp: true,
            replyToName: nextFollowUp.fromName || '',
            followUpReason: nextFollowUp.reason || '',
            time: Date.now()
          };
          m.transcript.push(entry);
          this.allQuotes.push(entry);
          this.onEvent({
            type: 'meeting_speech',
            speakerName: speaker.name,
            source: entry.source,
            text: entry.text,
            isFollowUp: true
          });
          const readMs = Math.max(2800, Math.min(4800, entry.text.length * 90));
          m.nextSpeakAt = Date.now() + readMs;
        })
        .catch(() => {
          if (this.meeting !== m || m.sessionToken !== sessionToken) return;
          m.aiSpeakingBusy = false;
          m.liveSpeech = null;
          m.activeFollowUp = null;
          m.nextSpeakAt = Date.now() + 900;
        });
      return;
    }

    const speakerId = m.speakerQueue[m.speakerIndex];
    const speaker = this.players.find((p) => p.id === speakerId && p.alive);
    if (!speaker) {
      m.speakerIndex++;
      return;
    }

    // Human speaker slot: generous 35s window or advance immediately on "说完/过"
    if (!speaker.isAI) {
      if (!m.humanTurnDeadline) {
        m.humanTurnDeadline = now + HUMAN_TURN_SEC * 1000;
      }
      if (m.humanDoneIds.has(speaker.id) || now >= m.humanTurnDeadline) {
        m.humanTurnDeadline = 0;
        m.speakerIndex++;
        m.nextSpeakAt = now + 600;
        this.prefetchNextRegularSpeaker();
      }
      return;
    }

    // AI speaker slot: live SSE streaming + readable TTS-aligned cadence!
    m.aiSpeakingBusy = true;
    m.liveSpeech = {
      speakerId: speaker.id,
      speakerName: speaker.name,
      color: speaker.color,
      text: ''
    };
    this.meetingBrain
      .generateSpeechStream(speaker, this, (partial) => {
        if (
          this.phase === 'discuss' &&
          this.meeting === m &&
          m.sessionToken === sessionToken &&
          m.liveSpeech?.speakerId === speaker.id
        ) {
          m.liveSpeech.text = partial;
        }
      })
      .then((res) => {
        if (this.phase !== 'discuss' || this.meeting !== m || m.sessionToken !== sessionToken) return;
        m.aiSpeakingBusy = false;
        m.liveSpeech = null;
        speaker.lastThought = res.thought;
        if (res.source === 'llm') this.recordStrategyNote(speaker, res.thought, m.round);
        const entry = {
          id: `sp_${Date.now()}_${Math.random().toString(36).slice(2, 5)}`,
          speakerId: speaker.id,
          speakerName: speaker.name,
          color: speaker.color,
          hat: speaker.hat,
          text: res.speech,
          thought: res.thought,
          roleName: ROLES[speaker.role].name,
          latencyMs: res.latencyMs || 0,
          source: res.source || 'local',
          time: Date.now()
        };
        m.transcript.push(entry);
        this.allQuotes.push(entry);
        this.onEvent({
          type: 'meeting_speech',
          speakerName: speaker.name,
          source: entry.source,
          text: entry.text
        });
        m.speakerIndex++;
        // Snappy cadence matched to concise 18~42 char speeches!
        const readMs = Math.max(3200, Math.min(5400, entry.text.length * 95));
        m.nextSpeakAt = Date.now() + readMs;
        // Start preparing the NEXT confirmed regular AI speaker while viewers read this testimony!
        this.prefetchNextRegularSpeaker();
      })
      .catch(() => {
        if (this.meeting !== m || m.sessionToken !== sessionToken) return;
        m.aiSpeakingBusy = false;
        m.liveSpeech = null;
        m.speakerIndex++;
        m.nextSpeakAt = Date.now() + 1200;
        this.prefetchNextRegularSpeaker();
      });
  }

  scheduleAIVotes(now) {
    const aliveAI = this.players.filter((p) => p.alive && p.isAI);
    const meeting = this.meeting;
    if (!aliveAI.length || !meeting) return;
    meeting.votingBusy = true;
    meeting.aiVotesScheduled = true;
    void now;

    let revealIndex = 0;
    const registered = new Set();
    const recordDecision = (dec) => {
      if (!dec?.playerId || registered.has(dec.playerId)) return;
      if (this.phase !== 'vote' || this.meeting !== meeting) return;
      registered.add(dec.playerId);
      const target = this.players.find((p) => p.alive && p.name === dec.targetName);
      const targetId = target ? target.id : 'skip';
      // Authoritative ledger: recorded immediately when LLM returns so slow seats NEVER drop at deadline!
      meeting.pendingVotes.set(dec.playerId, targetId);
      if (dec.reasonMeta) {
        meeting.voteReasons?.set(dec.playerId, dec.reasonMeta);
      }

      const idx = revealIndex++;
      const totalExpected = Math.max(1, aliveAI.length);
      const timeLeft = Math.max(0, this.phaseEndsAt - Date.now() - 450);
      const desiredDelay = 1200 + idx * 800;
      const maxSlot = Math.floor((timeLeft / totalExpected) * (idx + 1));
      const delay = timeLeft <= 250 ? 0 : Math.min(desiredDelay, Math.max(120, maxSlot));
      const timer = setTimeout(() => {
        if (this.phase === 'vote' && this.meeting === meeting) {
          this.castVote(dec.playerId, targetId, Date.now());
        }
      }, delay);
      meeting.voteRevealTimers.push(timer);
    };

    this.meetingBrain
      .decideAllVotesParallel(aliveAI, this, recordDecision)
      .then((decisions) => {
        if (this.phase !== 'vote' || this.meeting !== meeting) return;
        meeting.votingBusy = false;
        if (Array.isArray(decisions)) {
          for (const dec of decisions) recordDecision(dec);
        }
      })
      .catch(() => {
        if (this.meeting === meeting) meeting.votingBusy = false;
      });
  }

  isMatchAlreadyDecided() {
    const isFree = (p) => p.alive && !p.swallowedBy;
    const alivePelicans = this.players.filter((p) => isFree(p) && p.role === 'pelican');
    const aliveDucks = this.players.filter((p) => isFree(p) && isDuckRole(p.role)).length;
    const aliveGeese = this.players.filter((p) => isFree(p) && ROLES[p.role].faction === 'goose').length;
    const aliveNonDucks = this.players.filter((p) => isFree(p) && !isDuckRole(p.role)).length;
    const aliveSheriff = this.players.some((p) => isFree(p) && p.role === 'sheriff');
    if (alivePelicans.length > 0) {
      const otherFree = this.players.filter((p) => isFree(p) && p.role !== 'pelican').length;
      if (otherFree === 0) return true;
      if (aliveDucks === 0 && !aliveSheriff && otherFree <= alivePelicans.length) return true;
    }
    if (aliveDucks === 0 && alivePelicans.length === 0 && aliveGeese > 0) return true;
    if (aliveGeese === 0 && aliveDucks > 0 && alivePelicans.length === 0) return true;
    const combatCounterAlive = aliveSheriff || alivePelicans.length > 0;
    const duelContinues = aliveDucks === aliveNonDucks && combatCounterAlive;
    if (aliveDucks > 0 && aliveDucks >= aliveNonDucks && !duelContinues) return true;
    if (aliveGeese === 0 && aliveDucks === 0 && alivePelicans.length === 0) return true;
    return false;
  }

  checkWinConditions(now) {
    if (this.phase === 'lobby' || this.phase === 'ended') return true;
    const isFree = (p) => p.alive && !p.swallowedBy;
    const alivePelicans = this.players.filter((p) => isFree(p) && p.role === 'pelican');
    const aliveDucks = this.players.filter((p) => isFree(p) && isDuckRole(p.role)).length;
    const aliveGeese = this.players.filter((p) => isFree(p) && ROLES[p.role].faction === 'goose').length;
    const aliveNonDucks = this.players.filter((p) => isFree(p) && !isDuckRole(p.role)).length;
    const aliveSheriff = this.players.some((p) => isFree(p) && p.role === 'sheriff');

    // 0. Official Pelican solo win:
    //    (a) Pelican is the last free player standing (everyone else eaten or eliminated), OR
    //    (b) 1 Pelican vs 1 unarmed opponent (no Duck, no Sheriff) -> opponent cannot kill Pelican and 1v1 vote always ties!
    if (alivePelicans.length > 0) {
      const otherFreePlayers = this.players.filter((p) => isFree(p) && p.role !== 'pelican');
      const otherFree = otherFreePlayers.length;
      if (otherFree === 0) {
        const winner = alivePelicans[0];
        this.finishMatch(
          'pelican',
          `🦅 鹈鹕【${winner.name}】吞尽庄园最后活口，中立单人独赢！`,
          now,
          '🦅 鹈鹕吞尽全场单人独赢！无人生还！'
        );
        return true;
      }
      if (aliveDucks === 0 && !aliveSheriff && otherFree <= alivePelicans.length) {
        const winner = alivePelicans[0];
        const lastNames = otherFreePlayers.map((p) => p.name).join('、');
        this.finishMatch(
          'pelican',
          `🦅 鹈鹕【${winner.name}】压制最后无反击能力的【${lastNames}】（无法反杀且 1v1 投票必平），中立单人独赢！`,
          now,
          '🦅 鹈鹕锁定胜局！中立单人独赢！'
        );
        return true;
      }
    }

    // 1. All Ducks AND Pelicans eliminated while Good Geese survive -> Good faction wins!
    if (aliveDucks === 0 && alivePelicans.length === 0 && aliveGeese > 0) {
      this.finishMatch('goose', '所有坏鸭与威胁均已被清除出庄园，好人阵营获胜！', now);
      return true;
    }

    // 2. All Good Geese eliminated while Ducks survive (and no Pelican left to eat Ducks) -> Ducks win!
    if (aliveGeese === 0 && aliveDucks > 0 && alivePelicans.length === 0) {
      this.finishMatch('duck', '好人阵营已全部阵亡，坏鸭阵营彻底掌控庄园获胜！', now);
      return true;
    }

    // 3. Ducks reach parity/majority over non-Ducks (unless Sheriff or Pelican is alive to fight back!)
    const combatCounterAlive = aliveSheriff || alivePelicans.length > 0;
    const duelContinues = aliveDucks === aliveNonDucks && combatCounterAlive;
    if (aliveDucks > 0 && aliveDucks >= aliveNonDucks && !duelContinues) {
      this.finishMatch(
        'duck',
        `存活坏鸭(${aliveDucks})已压制剩余非坏鸭(${aliveNonDucks})，坏鸭阵营掌控庄园获胜！`,
        now
      );
      return true;
    }

    // 4. Official task win: ONLY when Good Geese are still alive, sabotage is cleared, and 100% of fixed tasks are done!
    const { done, total } = this.getTaskCounts();
    if (aliveGeese > 0 && !this.lightsOut && !this.fireCrisis && total > 0 && done >= total) {
      this.finishMatch('goose', '庄园所有任务已 100% 完成，好人阵营获胜！', now);
      return true;
    }

    // 5. Deadlock guard: all Geese, Ducks, and Pelicans eliminated (e.g., mutual kill leaving only Dodo or 0 free players)
    if (aliveGeese === 0 && aliveDucks === 0 && alivePelicans.length === 0) {
      this.finishMatch('duck', '好人阵营已全部阵亡，无人能阻止庄园沦陷，坏鸭阵营获胜！', now);
      return true;
    }
    return false;
  }

  finishMatch(winner, reason, now, headline = '') {
    this.pendingCanadianReport = null;
    // Finalize anyone still trapped inside a Pelican's stomach so settlement status & kill count stay 100% accurate!
    for (const p of this.players) {
      if (p.alive && p.swallowedBy) {
        const peli = this.players.find((pl) => pl.id === p.swallowedBy);
        // Win checks never count belly victims as free survivors, so the settlement must not either.
        p.alive = false;
        p.diedRound = (this.roundNumber || 0) + 1;
        p.deathReason = winner === 'pelican' ? `被鹈鹕(${peli?.name || ''})吞食消化` : '葬身鹈鹕腹中';
        if (peli) peli.kills++;
        p.swallowedBy = null;
      }
      p.swallowedIds = [];
    }
    this.phase = 'ended';
    this.summary = {
      winner,
      headline,
      reason,
      durationSec: Math.max(1, Math.round((now - (this.matchStartedAt || now)) / 1000)),
      roster: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        coachName: p.coachName || '',
        isHuman: Boolean(p.coachId),
        llmModel: this.getPlayerLlmDisplayLabel(p),
        color: p.color,
        hat: p.hat,
        roleId: p.role,
        roleName: ROLES[p.role].name,
        faction: ROLES[p.role].faction,
        alive: p.alive,
        deathReason: p.deathReason || '',
        kills: p.kills,
        swallowCount: p.swallowCount || 0,
        tasksDone: ROLES[p.role].faction === 'goose' ? p.completedTasks.size : 0
      })),
      timeline: this.matchTimeline.slice(),
      turningPoints: this.buildTurningPoints(),
      meetings: this.fullMeetingRecords.slice(),
      factCheck: this.buildFactCheckData(),
      commitments: this.commitments.slice(-24),
      quotes: this.allQuotes.slice(-12),
      endedAt: now
    };
    this.onEvent({ type: 'match_ended', summary: this.summary });
  }

  // Can a living, non-omniscient viewer legitimately see an effect at (x, y)? Same eyes as the snapshot: sightline or the CCTV they watch.
  canViewerSeeFx(me, x, y, now = Date.now()) {
    if (me.swallowedBy) return false;
    const closedDoors = this.getClosedDoors(now);
    if (canPlayerSeePoint(me, x, y, this.lightsOut, closedDoors)) return true;
    const cam = !this.lightsOut && me.watchingCamIndex >= 0 ? CCTV_CAMERAS[me.watchingCamIndex] : null;
    return Boolean(cam && dist2D(cam.x, cam.y, x, y) <= cam.radius && isSegmentClear(cam.x, cam.y, x, y, 0, false, closedDoors));
  }

  /**
   * Per-viewer copy of an engine event: full for omniscient viewers (same rule as snapshot),
   * a reduced copy or null for living players so F12 never reveals killers, bombers or task-doers.
   */
  filterEventFor(event, clientId, now = Date.now()) {
    const viewerMode = this.getViewerMode(clientId);
    if (viewerMode === 'spectator') return event;
    if (viewerMode === 'guess') {
      // Eliminated coach who chose "keep guessing": ONLY public meeting/vote/lights/end events (zero hidden roam coords, morphs, or killer names!)
      switch (event.type) {
        case 'meeting_alert':
        case 'vote_started':
        case 'vote_cast':
        case 'eject_result':
        case 'roam_resumed':
        case 'match_ended':
          return event;
        case 'meeting_speech':
          return {
            type: 'meeting_speech',
            speakerName: event.speakerName,
            text: event.text,
            isFollowUp: Boolean(event.isFollowUp)
          };
        case 'lights_out':
        case 'lights_fixed':
          return { type: event.type };
        case 'fire_crisis_started':
        case 'fire_valve_closed':
        case 'fire_crisis_fixed':
          return { type: event.type, roomName: event.roomName || '', durationSec: event.durationSec || 0 };
        default:
          return null;
      }
    }
    const me = this.players.find((p) => p.id === clientId) || null;
    if (!me) return null;
    const isMine = (...ids) => ids.includes(clientId);
    const canHearWithin = (x, y, radius) =>
      !me.swallowedBy && typeof x === 'number' && typeof y === 'number' && dist2D(me.x, me.y, x, y) <= radius;

    switch (event.type) {
      case 'kill':
      case 'sheriff_misfire':
        if (!canHearWithin(event.x, event.y, KILL_SOUND_RANGE) && !this.canViewerSeeFx(me, event.x, event.y, now)) {
          return null;
        }
        return { type: event.type, x: event.x, y: event.y, lightsOut: Boolean(event.lightsOut ?? this.lightsOut) };
      case 'lights_out':
      case 'lights_fixed':
        return { type: event.type };
      case 'fire_crisis_started':
      case 'fire_valve_closed':
      case 'fire_crisis_fixed':
        return { type: event.type, roomName: event.roomName || '', durationSec: event.durationSec || 0 };
      case 'celebrity_died':
        // Celebrity death alert is strictly exclusive to Good Geese (Ducks/Neutrals never receive it).
        return ROLES[me.role]?.faction === 'goose' ? event : null;
      case 'door_locked':
        if (!canHearWithin(event.x, event.y, 650) && !this.canViewerSeeFx(me, event.x, event.y, now)) {
          return null;
        }
        return { type: 'door_locked', x: event.x, y: event.y };
      case 'bomb_planted':
        return isMine(event.planterId) ? event : null;
      case 'bomb_armed':
        return isMine(event.targetId) ? event : null;
      case 'bomb_passed':
        return isMine(event.fromId, event.toId) ? event : null;
      case 'bomb_exploded':
        if (!canHearWithin(event.x, event.y, KILL_SOUND_RANGE + 180) && !this.canViewerSeeFx(me, event.x, event.y, now)) {
          return null;
        }
        return { type: 'bomb_exploded', x: event.x, y: event.y };
      case 'morph_fx':
        if (isMine(event.playerId)) return event;
        return this.canViewerSeeFx(me, event.x, event.y, now) ? { type: event.type, x: event.x, y: event.y } : null;
      case 'pelican_swallow':
        if (isMine(event.pelicanId, event.victimId)) return event;
        return this.canViewerSeeFx(me, event.x, event.y, now) ? { type: event.type, x: event.x, y: event.y } : null;
      case 'pelican_release':
        if (
          !canHearWithin(event.x, event.y, 650) &&
          !this.canViewerSeeFx(me, event.x, event.y, now) &&
          !(event.freedNames || []).includes(me.name)
        ) {
          return null;
        }
        return { type: 'pelican_release', x: event.x, y: event.y };
      case 'vent':
        if (isMine(event.playerId)) return event;
        return (event.witnessNames || []).includes(me.name) || this.canViewerSeeFx(me, event.x, event.y, now)
          ? { type: event.type, x: event.x, y: event.y }
          : null;
      case 'inspect_fx':
        return isMine(event.detectiveId) ? event : null;
      case 'task_done':
      case 'coach_whisper_sent':
        return isMine(event.playerId) ? event : null;
      case 'roam_chat': {
        if (event.secretDuck && !isDuckRole(me.role)) return null;
        const direct = isMine(event.speakerId, event.targetId);
        const nearbyVisible =
          canHearWithin(event.x, event.y, ROAM_CHAT_RANGE + 110) && this.canViewerSeeFx(me, event.x, event.y, now);
        if (!direct && !nearbyVisible) return null;
        return {
          type: 'roam_chat',
          speakerId: isMine(event.speakerId) ? event.speakerId : event.publicSpeakerId || event.speakerId,
          name: event.name,
          text: event.text,
          secretDuck: Boolean(event.secretDuck)
        };
      }
      case 'meeting_speech':
        return {
          type: 'meeting_speech',
          speakerName: event.speakerName,
          text: event.text,
          isFollowUp: Boolean(event.isFollowUp)
        };
      case 'match_started':
      case 'meeting_alert':
      case 'vote_started':
      case 'vote_cast':
      case 'eject_result':
      case 'roam_resumed':
      case 'match_ended':
        return event;
      default:
        return null;
    }
  }

  getSnapshotFor(clientId, now = Date.now()) {
    const me = this.players.find((p) => p.id === clientId) || null;
    const viewerMode = this.getViewerMode(clientId);
    const omniscient = viewerMode === 'spectator';
    const isGuessMode = viewerMode === 'guess';
    const humanRec = this.humans.get(clientId);

    const finalDuel = this.isFinalDuel();
    const combatLockSec = finalDuel ? 3 : OPENING_KILL_LOCK_SEC;
    const killCdLeft =
      me && ROLES[me.role].canKill
        ? Math.max(
            0,
            Math.max(
              combatLockSec - (now - this.roamStartedAt) / 1000,
              KILL_COOLDOWN_SEC - (now - me.lastKillAt) / 1000
            )
          )
        : 0;

    const sabotageCdLeft =
      me && isDuckRole(me.role)
        ? Math.max(0, SABOTAGE_COOLDOWN_SEC - (now - this.lastSabotageAt) / 1000)
        : 0;

    const morphCdLeft =
      me && me.role === 'morphling'
        ? Math.max(0, MORPH_COOLDOWN_SEC - (now - me.lastMorphAt) / 1000)
        : 0;
    const inspectCdLeft =
      me && me.role === 'detective'
        ? Math.max(
            0,
            Math.max(
              OPENING_KILL_LOCK_SEC - (now - this.roamStartedAt) / 1000,
              INSPECT_COOLDOWN_SEC - (now - me.lastInspectAt) / 1000
            )
          )
        : 0;
    const eatCdLeft =
      me && me.role === 'pelican'
        ? Math.max(
            0,
            Math.max(
              combatLockSec - (now - this.roamStartedAt) / 1000,
              PELICAN_EAT_COOLDOWN_SEC - (now - me.lastEatAt) / 1000
            )
          )
        : 0;

    const closedDoors = this.getClosedDoors(now);
    const camerasActive = this.players.some((p) => p.alive && !p.swallowedBy && p.watchingCamIndex >= 0);
    const activeCam =
      me && me.alive && !me.swallowedBy && me.watchingCamIndex >= 0 ? CCTV_CAMERAS[me.watchingCamIndex] || null : null;

    const canSeeViaCam = (tx, ty) =>
      Boolean(
        activeCam &&
          dist2D(activeCam.x, activeCam.y, tx, ty) <= activeCam.radius &&
          isSegmentClear(activeCam.x, activeCam.y, tx, ty, 0, false, closedDoors)
      );

    const doorLockCdLeft =
      me && isDuckRole(me.role)
        ? Math.max(0, DOOR_LOCK_COOLDOWN_SEC - (now - this.lastDoorLockAt) / 1000)
        : 0;

    const visiblePlayers = this.players.flatMap((p) => {
      const hiddenInBelly = Boolean(p.swallowedBy) && this.phase === 'roam';
      const inVision = isGuessMode
        ? this.phase !== 'roam'
        : !hiddenInBelly &&
          (omniscient ||
            p.id === clientId ||
            this.phase !== 'roam' ||
            (p.alive &&
              (canPlayerSeePoint(me, p.x, p.y, this.lightsOut, closedDoors) || canSeeViaCam(p.x, p.y))));
      const revealRole =
        omniscient || p.id === clientId || (me && isDuckRole(me.role) && isDuckRole(p.role));
      const disp =
        this.phase === 'roam' && !isGuessMode
          ? this.getDisplayedIdentity(p, now)
          : { name: p.name, color: p.color, hat: p.hat, morphed: false };
      // Official hidden bomb rule: ONLY the carrier (once armed), Duck faction, or omniscient spectators see the bomb!
      const canSeeBombOnP =
        omniscient ||
        (!isGuessMode && p.id === clientId && p.bomb && now >= p.bomb.armedAt) ||
        Boolean(!isGuessMode && me && isDuckRole(me.role));
      const bombLeftSec =
        p.alive && p.bomb && canSeeBombOnP && (omniscient || now >= p.bomb.armedAt || (me && isDuckRole(me.role)))
          ? Math.max(1, Math.ceil((p.bomb.explodesAt - now) / 1000))
          : 0;
      const h = this.humans.get(p.id);
      const entry = {
        id: p.id,
        name: isGuessMode || revealRole ? p.name : disp.name,
        isAI: p.isAI,
        color: isGuessMode ? p.color : disp.color,
        hat: isGuessMode ? p.hat : disp.hat,
        morphedAs: !isGuessMode && revealRole && disp.morphed ? disp.name : '',
        morphedLeftSec: !isGuessMode && revealRole && disp.morphed ? Math.max(1, Math.ceil((p.morph.expiresAt - now) / 1000)) : 0,
        bombLeftSec: inVision ? bombLeftSec : 0,
        swallowedCount: !isGuessMode && revealRole && p.role === 'pelican' ? p.swallowedIds.length : 0,
        swallowedBy: omniscient || (!isGuessMode && p.id === clientId) ? p.swallowedBy || '' : '',
        alive: p.alive,
        visible: inVision,
        talking: isGuessMode && this.phase === 'roam' ? false : Boolean(h?.talking),
        roleId: revealRole ? p.role : 'unknown',
        roleName: revealRole ? ROLES[p.role].name : '未知',
        x: !isGuessMode && (inVision || p.id === clientId) ? Math.round(p.x) : -9999,
        y: !isGuessMode && (inVision || p.id === clientId) ? Math.round(p.y) : -9999,
        speed: inVision && !isGuessMode ? Math.round(Math.hypot(p.vx, p.vy)) : 0,
        facing: p.facing,
        doingTask: inVision && !isGuessMode ? Boolean(p.doingTaskId) : false,
        roomName: !isGuessMode && (inVision || p.id === clientId) ? getRoomAt(p.x, p.y).name : '',
        bubbleText:
          !isGuessMode &&
          inVision &&
          p.bubbleUntil > now &&
          (!p.bubbleSecretDuck || omniscient || (me && isDuckRole(me.role)))
            ? p.bubbleText
            : '',
        bubbleSecret: Boolean(
          !isGuessMode &&
            inVision &&
            p.bubbleUntil > now &&
            p.bubbleSecretDuck &&
            (omniscient || (me && isDuckRole(me.role)))
        ),
        thought: omniscient ? p.lastThought : ''
      };
      if (omniscient || isGuessMode || p.id === clientId || !this.isDisguised(p, now)) return [entry];
      // The disguised body moves under the alias; the real seat stays listed but unseen so roster membership never changes.
      return [
        { ...entry, id: p.aliasId },
        {
          ...entry,
          name: p.name,
          color: p.color,
          hat: p.hat,
          morphedAs: '',
          morphedLeftSec: 0,
          bombLeftSec: 0,
          visible: false,
          x: -9999,
          y: -9999,
          speed: 0,
          doingTask: false,
          roomName: '',
          bubbleText: ''
        }
      ];
    });

    const visibleBodies = isGuessMode
      ? []
      : this.bodies.filter((b) => {
          if (b.hiddenFromGood && !omniscient && me && ROLES[me.role]?.faction === 'goose') {
            return false;
          }
          return (
            omniscient ||
            canPlayerSeePoint(me, b.x, b.y, this.lightsOut, closedDoors) ||
            canSeeViaCam(b.x, b.y)
          );
        });

    const meetingSnap = this.meeting
      ? {
          reason: this.meeting.reason,
          reporterId: this.meeting.reporterId,
          reporterName: this.meeting.reporterName,
          reporterColor: this.meeting.reporterColor,
          victimName: this.meeting.victimName,
          location: this.meeting.location,
          currentSpeakerId:
            this.meeting.inFollowUp && this.meeting.activeFollowUp
              ? this.meeting.activeFollowUp.player.id
              : this.meeting.speakerQueue[this.meeting.speakerIndex] || null,
          inFollowUp: Boolean(this.meeting.inFollowUp),
          followUpCount: this.meeting.followUpCount || 0,
          followUpMax: MAX_FOLLOWUP_SPEECHES,
          liveSpeech: this.meeting.liveSpeech,
          votingBusy: Boolean(this.meeting.votingBusy),
          humanTurnLeft:
            this.phase === 'discuss' && this.meeting.humanTurnDeadline
              ? Math.max(0, Math.ceil((this.meeting.humanTurnDeadline - now) / 1000))
              : 0,
          transcript: this.meeting.transcript.map((t) => ({
            ...t,
            roleName: omniscient ? t.roleName : '',
            thought: omniscient ? t.thought : ''
          })),
          votedIds: [...this.meeting.votes.keys()],
          timeLeft:
            this.phase === 'vote' ? Math.max(0, Math.ceil((this.phaseEndsAt - now) / 1000)) : 0
        }
      : null;

    // Bottom-left roam chat feed:
    // - Omniscient spectators see recent manor-wide chats (with room tags) so they never miss alliances or lies.
    // - Eliminated "guess" coaches receive [] during roam (zero hidden info leak).
    // - Living coaches only see conversations involving their own AI (clean first-person fog of war).
    const visibleRoamChats = isGuessMode
      ? []
      : this.roamChatLog
          .filter((c) => {
            if (now - c.time > 18000) return false;
            if (c.secretDuck) {
              return omniscient || Boolean(me && isDuckRole(me.role));
            }
            return omniscient || c.speakerId === clientId || c.targetId === clientId;
          })
          .slice(omniscient ? -5 : -3)
          .map(({ publicSpeakerId, publicTargetId, ...c }) =>
            omniscient
              ? c
              : {
                  ...c,
                  speakerId: c.speakerId === clientId ? c.speakerId : publicSpeakerId || c.speakerId,
                  targetId: c.targetId === clientId ? c.targetId : publicTargetId || c.targetId
                }
          );

    const activeHostLlm = this.getPlayerLlmConfig(me || {});
    return {
      phase: this.phase,
      roomCode: this.roomCode,
      isPublic: this.isPublic,
      selfId: clientId,
      hostId: this.hostId,
      isHost: clientId === this.hostId,
      viewerMode,
      omniscient,
      elimChoicePending: Boolean(
        isGuessMode &&
          !humanRec?.eliminatedChoiceAck &&
          !(this.phase === 'eject' && (this.ejectResult?.willSettleNow || this.ejectResult?.dodoWinner)) &&
          !this.isMatchAlreadyDecided()
      ),
      canRevealSpectator: Boolean(isGuessMode),
      coachReplay:
        viewerMode === 'coach' && (this.phase === 'discuss' || this.phase === 'vote')
          ? this.getCoachReplayFor(clientId)
          : null,
      coachReplayKey:
        viewerMode === 'coach' && (this.phase === 'discuss' || this.phase === 'vote')
          ? `${this.roomCode}|${this.matchSeq || 0}|${this.roundNumber || 1}|${clientId}|${this.actionFrames.length}`
          : '',
      lightsOut: this.lightsOut,
      fireCrisis: this.getFireCrisisSnapshot(now),
      finalDuel,
      closedDoors,
      camerasActive,
      powerFixPct: Number((this.powerFixProgress / 2.0).toFixed(2)),
      taskRatio: Number(this.getDisplayedTaskProgressRatio().toFixed(2)),
      totalPlayers: this.totalPlayers,
      duckCount: this.duckCount,
      enableSpecialRoles: this.enableSpecialRoles,
      enabledRoles: { ...this.enabledRoles },
      shareHostLlmForBots: this.shareHostLlmForBots,
      globalLlmEnabled: Boolean(activeHostLlm),
      globalLlmModel: activeHostLlm?.model || '',
      lobbyChat: this.lobbyChat,
      roamChats: visibleRoamChats,
      activeCommitments: omniscient
        ? this.commitments
            .filter((c) => c.status === 'active')
            .map((c) => ({
              id: c.id,
              kind: c.kind,
              kindLabel: c.kindLabel,
              requesterId: c.requesterId,
              requesterName: c.requesterName,
              keeperId: c.keeperId,
              keeperName: c.keeperName,
              roomName: c.roomName
            }))
        : [],
      ghostChat: omniscient ? this.ghostChat : [],
      humans: [...this.humans.values()].map((h) => ({
        id: h.id,
        name: h.name,
        color: h.color,
        hat: h.hat,
        persona: h.persona,
        spectator: h.spectator,
        ready: h.ready,
        connected: h.connected,
        isHost: h.id === this.hostId,
        llmLabel:
          h.llmConfig?.enabled && h.llmConfig.apiKey
            ? h.llmConfig.model || '自定义模型'
            : '内置瞬算'
      })),
      me: me
        ? {
            id: me.id,
            name: me.name,
            roleId: me.role,
            roleName: ROLES[me.role].name,
            roleDesc: ROLES[me.role].desc,
            roleColor: ROLES[me.role].color,
            persona: me.persona,
            canKill: ROLES[me.role].canKill,
            canVent: ROLES[me.role].canVent,
            canSabotage: ROLES[me.role].canSabotage,
            alive: me.alive,
            meetingsLeft: me.meetingsLeft ?? 0,
            canCallBell: this.canRingEmergencyBell(me, now),
            statusText: me.statusText || '',
            thought: me.lastThought || '',
            playbookHint: me.ai.playbook?.summary || '',
            decision: me.lastDecision || null,
            recentClues: me.clues.slice(-3).map((c) => c.text),
            whispersLeft: me.whispersLeft,
            whispersPerRound: COACH_WHISPERS_PER_ROUND,
            coachWhisper: me.coachWhisper,
            llmLabel:
              this.getPlayerLlmConfig(me)?.model || '内置瞬算',
            tasks: me.tasks.map((tId) => ({
              ...TASKS.find((t) => t.id === tId),
              done: me.completedTasks.has(tId)
            })),
            taskPct: Number((me.taskProgress / TASK_DURATION_SEC).toFixed(2)),
            killCd: Number(killCdLeft.toFixed(1)),
            sabotageCd: Number(sabotageCdLeft.toFixed(1)),
            doorLockCd: Number(doorLockCdLeft.toFixed(1)),
            morphCd: Number(morphCdLeft.toFixed(1)),
            morphSampleName: me.morphSample?.name || '',
            morphRememberedNames: me.role === 'morphling' ? this.getRememberedMorphTargets(me).map((m) => m.name) : [],
            morphedAs: me.morph && now < me.morph.expiresAt ? me.morph.name : '',
            morphedLeftSec: me.morph && now < me.morph.expiresAt ? Math.max(1, Math.ceil((me.morph.expiresAt - now) / 1000)) : 0,
            inspectCd: Number(inspectCdLeft.toFixed(1)),
            inspectedThisRound: Boolean(me.inspectedThisRound),
            eatCd: Number(eatCdLeft.toFixed(1)),
            swallowedCount: me.role === 'pelican' ? me.swallowedIds.length : 0,
            swallowedBy: me.swallowedBy || '',
            swallowedByName: me.swallowedBy
              ? this.players.find((pl) => pl.id === me.swallowedBy)?.name || ''
              : '',
            bombLeftSec: me.bomb && now >= me.bomb.armedAt ? Math.max(1, Math.ceil((me.bomb.explodesAt - now) / 1000)) : 0,
            watchingCamIndex: me.watchingCamIndex,
            nearSecurity: dist2D(me.x, me.y, SECURITY_DESK.x, SECURITY_DESK.y) <= SECURITY_DESK.radius + 35
          }
        : null,
      players: visiblePlayers,
      bodies: omniscient ? visibleBodies : visibleBodies.map(({ killerId, ...body }) => body),
      meeting: meetingSnap,
      ejectResult: this.ejectResult,
      summary: this.summary
    };
  }
}
