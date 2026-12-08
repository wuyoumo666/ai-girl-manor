import crypto from 'node:crypto';
import { isDuckRole } from '../shared/protocol.js';
import { ManorGameEngine } from './gameEngine.js';

function tokensMatch(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string' || !a || a.length !== b.length) return false;
  return crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const ROOM_CODE_LEN = 6;
const MAX_ROOMS = 60;
const MAX_HUMANS_PER_ROOM = 8;
const MAX_ROOM_CONNECTIONS = 16; // Up to 8 seated coaches + 8 spectators
const EMPTY_LOBBY_TTL_MS = 3 * 60 * 1000;
const EMPTY_ACTIVE_TTL_MS = 15 * 60 * 1000;

export function normalizeRoomCode(raw) {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, ROOM_CODE_LEN);
}

function generateRoomCode(existing) {
  for (let attempt = 0; attempt < 40; attempt++) {
    let code = '';
    for (let i = 0; i < ROOM_CODE_LEN; i++) {
      code += ROOM_ALPHABET[Math.floor(Math.random() * ROOM_ALPHABET.length)];
    }
    if (!existing.has(code)) return code;
  }
  return `R${Date.now().toString(36).toUpperCase().slice(-5)}`;
}

function logRoomEvent(roomCode, engine, event) {
  const tag = roomCode ? `[${roomCode}] ` : '';
  if (event.type === 'match_started' || event.type === 'match_ended') {
    const alive = engine.players.filter((p) => p.alive);
    const ducks = alive.filter((p) => isDuckRole(p.role)).length;
    console.log(
      `${tag}[MANOR] ${event.type} | alive=${alive.length}(ducks=${ducks})${
        event.summary ? ` winner=${event.summary.winner} reason=${event.summary.reason}` : ''
      }`
    );
  } else if (event.type === 'kill') {
    console.log(
      `${tag}[MANOR] kill | ${event.killerName} -> ${event.victimName} @${event.roomName} lightsOut=${Boolean(
        event.lightsOut
      )} stack=${Boolean(event.isStackKill)}(${(event.stackNames || []).join(',')}) witnesses=[${(
        event.witnessNames || []
      ).join(',')}]`
    );
  } else if (event.type === 'meeting_alert') {
    console.log(
      `${tag}[MANOR] meeting_alert | reason=${event.reason} by=${event.reporterName} victim=${event.victimName || '-'} @${event.location}`
    );
  } else if (event.type === 'meeting_speech' && event.text) {
    console.log(`${tag}[SPEECH] ${event.speakerName}(${event.source || 'human'}): ${event.text}`);
  } else if (event.type === 'eject_result' && event.result) {
    const tStr = (event.result.voteTotals || []).map((v) => `${v.targetName}:${v.count}`).join(' ');
    console.log(`${tag}[EJECT] ${event.result.title} | votes=[${tStr}]`);
  }
}

export class RoomManager {
  constructor({ maxRooms = MAX_ROOMS, defaultShareHostLlm = false, silent = false } = {}) {
    this.rooms = new Map(); // code -> { code, engine, clients: Map<clientId, ws>, createdAt, emptySince }
    this.clientRoom = new Map(); // clientId -> code
    this.clientTokens = new Map(); // clientId -> private reconnect authToken (NEVER broadcast!)
    this.maxRooms = maxRooms;
    this.defaultShareHostLlm = defaultShareHostLlm;
    this.silent = silent;
  }

  createRoom({ isPublic = true, code = null, now = Date.now() } = {}) {
    this.cleanupEmptyRooms(now);
    if (this.rooms.size >= this.maxRooms) {
      return { ok: false, error: '当前在线房间数已达上限，请稍后再试或加入已有公开房间。' };
    }
    const desired = normalizeRoomCode(code);
    const roomCode = desired.length === ROOM_CODE_LEN && !this.rooms.has(desired)
      ? desired
      : generateRoomCode(this.rooms);

    const room = {
      code: roomCode,
      clients: new Map(),
      createdAt: now,
      emptySince: now,
      lastBroadcastAt: 0,
      lastBroadcastPhase: '',
      dirty: true,
      sentSummaryAt: new Map(),
      sentReplayKey: new Map(),
      engine: null
    };
    room.engine = new ManorGameEngine(
      (event) => {
        room.dirty = true;
        if (!this.silent) logRoomEvent(roomCode, room.engine, event);
        for (const [cid, sock] of room.clients.entries()) {
          if (sock.readyState !== 1) continue;
          const view = room.engine.filterEventFor(event, cid);
          if (view) sock.send(JSON.stringify({ type: 'event', event: view }));
        }
      },
      {
        roomCode,
        isPublic: Boolean(isPublic),
        shareHostLlmForBots: this.defaultShareHostLlm
      }
    );
    this.rooms.set(roomCode, room);
    return { ok: true, code: roomCode, isPublic: room.engine.isPublic, room };
  }

  getRoom(code) {
    const norm = normalizeRoomCode(code);
    return norm ? this.rooms.get(norm) || null : null;
  }

  listPublicRooms() {
    const list = [];
    for (const room of this.rooms.values()) {
      const e = room.engine;
      if (!e.isPublic) continue;
      const connectedHumans = [...e.humans.values()].filter((h) => h.connected);
      if (connectedHumans.length === 0) continue;
      const host = e.hostId ? e.humans.get(e.hostId) : connectedHumans[0];
      list.push({
        code: room.code,
        hostName: host?.name || '庄园房主',
        humansCount: connectedHumans.length,
        totalPlayers: e.totalPlayers,
        duckCount: e.duckCount,
        enableSpecialRoles: e.enableSpecialRoles,
        phase: e.phase,
        isPublic: e.isPublic
      });
    }
    return list.sort((a, b) => (a.phase === 'lobby' ? -1 : 1) - (b.phase === 'lobby' ? -1 : 1) || b.humansCount - a.humansCount);
  }

  joinRoom(code, clientId, ws, { now = Date.now(), authToken = '' } = {}) {
    const room = this.getRoom(code);
    if (!room) {
      return { ok: false, error: '房间不存在或已关闭，请核对 6 位房间码或新建房间。' };
    }

    // Security: once a clientId has an issued private token, any reconnect/takeover MUST present the matching token.
    // Copying another player's public id from DevTools (F12) cannot hijack their seat or API config!
    const existingToken = this.clientTokens.get(clientId);
    if (existingToken && !tokensMatch(existingToken, String(authToken || ''))) {
      return {
        ok: false,
        code: 'auth_failed',
        error: '身份令牌校验失败，无法接管他人席位。'
      };
    }

    // If reconnecting to a different room, detach cleanly from previous room first
    const prevCode = this.clientRoom.get(clientId);
    if (prevCode && prevCode !== room.code) {
      this.leaveRoom(clientId, null, now);
    }

    const e = room.engine;
    const isReturning = e.humans.has(clientId);
    const connectedHumans = [...e.humans.values()].filter((h) => h.connected && h.id !== clientId);
    const seatedCount = connectedHumans.filter((h) => !h.spectator).length;
    if (!isReturning && connectedHumans.length >= MAX_ROOM_CONNECTIONS) {
      return { ok: false, error: `房间 ${room.code} 在线人数已达上限（${MAX_ROOM_CONNECTIONS} 人）。` };
    }
    if (!isReturning && e.phase === 'lobby' && seatedCount >= MAX_HUMANS_PER_ROOM) {
      // Room seats are full -> let latecomers still join directly into spectator mode!
      // Registering with spectator: true happens right below.
    }

    const issuedToken = existingToken || crypto.randomBytes(24).toString('hex');
    this.clientTokens.set(clientId, issuedToken);

    const prevSock = room.clients.get(clientId);
    if (prevSock && prevSock !== ws && prevSock.readyState === 1) {
      prevSock.close(1000, 'reconnected');
    }

    room.clients.set(clientId, ws);
    room.sentSummaryAt.delete(clientId);
    room.sentReplayKey.delete(clientId);
    room.dirty = true;
    room.emptySince = 0;
    this.clientRoom.set(clientId, room.code);
    const autoSpectator = !isReturning && (e.phase !== 'lobby' || seatedCount >= MAX_HUMANS_PER_ROOM);
    const human = e.registerHuman(clientId, autoSpectator ? { spectator: true } : {});
    return { ok: true, room, human, authToken: issuedToken };
  }

  leaveRoom(clientId, ws = null, now = Date.now()) {
    const code = this.clientRoom.get(clientId);
    if (!code) return;
    const room = this.rooms.get(code);
    if (!room) {
      this.clientRoom.delete(clientId);
      return;
    }
    const cur = room.clients.get(clientId);
    if (ws && cur && cur !== ws) return; // stale socket close event after fast reconnect
    room.clients.delete(clientId);
    room.sentSummaryAt.delete(clientId);
    room.sentReplayKey.delete(clientId);
    room.dirty = true;
    this.clientRoom.delete(clientId);
    room.engine.markHumanDisconnected(clientId, now);
    if (room.clients.size === 0) {
      room.emptySince = now;
    }
  }

  kickHuman(hostId, targetId, now = Date.now()) {
    const code = this.clientRoom.get(hostId);
    if (!code) return { ok: false, error: '当前不在房间内' };
    const room = this.rooms.get(code);
    if (!room) return { ok: false, error: '房间不存在' };
    const e = room.engine;
    if (e.hostId !== hostId) return { ok: false, error: '只有房主可以移出玩家' };
    if (e.phase !== 'lobby') return { ok: false, error: '仅在大厅阶段可移出玩家' };
    if (!targetId || targetId === hostId || !e.humans.has(targetId)) {
      return { ok: false, error: '目标玩家不存在' };
    }

    const targetSock = room.clients.get(targetId);
    room.clients.delete(targetId);
    room.sentSummaryAt.delete(targetId);
    room.sentReplayKey.delete(targetId);
    room.dirty = true;
    this.clientRoom.delete(targetId);
    this.clientTokens.delete(targetId);
    e.removeHuman(targetId);
    if (room.clients.size === 0) room.emptySince = now;
    if (targetSock && targetSock.readyState === 1) {
      try {
        targetSock.send(JSON.stringify({ type: 'room_error', code: 'kicked', error: '你已被房主移出该房间。' }));
        targetSock.close(4009, 'kicked');
      } catch {
        // ignore
      }
    }
    return { ok: true };
  }

  handleMessage(clientId, msg, now = Date.now()) {
    const code = this.clientRoom.get(clientId);
    if (!code) return false;
    const room = this.rooms.get(code);
    if (!room) return false;
    room.dirty = true;
    if (msg?.type === 'kick_human') {
      return this.kickHuman(clientId, String(msg.targetId || ''), now).ok;
    }
    return room.engine.handleClientMessage(clientId, msg, now);
  }

  stepAll(dt, now = Date.now()) {
    for (const room of this.rooms.values()) {
      if (room.clients.size === 0 && room.engine.phase === 'lobby') continue;
      room.engine.step(dt, now);
      if (room.clients.size === 0) continue;

      const phase = room.engine.phase;
      // Keep physics at 30Hz, but throttle network snapshots by phase so lobby/meeting/summary
      // never flood clients with 30 full JSON payloads per second.
      const minIntervalMs =
        phase === 'roam'
          ? 44 // ~22Hz extra-smooth interpolated roam
          : phase === 'discuss' || phase === 'vote'
            ? room.engine.meeting?.liveSpeech
              ? 85 // brisk live-speech subtitle updates
              : 180
            : 280; // lobby / alert / eject / ended

      const phaseChanged = phase !== room.lastBroadcastPhase;
      if (!room.dirty && !phaseChanged && now - room.lastBroadcastAt < minIntervalMs) {
        continue;
      }
      if (phaseChanged && phase !== 'ended') {
        room.sentSummaryAt.clear();
      }
      if (phaseChanged && phase !== 'discuss' && phase !== 'vote') {
        room.sentReplayKey.clear();
      }
      room.dirty = false;
      room.lastBroadcastAt = now;
      room.lastBroadcastPhase = phase;

      for (const [clientId, ws] of room.clients.entries()) {
        if (ws.readyState !== 1) continue;
        const snap = room.engine.getSnapshotFor(clientId, now);
        if (snap.phase === 'ended' && snap.summary) {
          if (room.sentSummaryAt.get(clientId) === snap.summary.endedAt) {
            snap.summary = { endedAt: snap.summary.endedAt, unchanged: true };
          } else {
            room.sentSummaryAt.set(clientId, snap.summary.endedAt);
          }
        }
        if (Array.isArray(snap.coachReplay) && snap.coachReplay.length > 0 && snap.coachReplayKey) {
          if (room.sentReplayKey.get(clientId) === snap.coachReplayKey) {
            snap.coachReplay = { key: snap.coachReplayKey, unchanged: true };
          } else {
            room.sentReplayKey.set(clientId, snap.coachReplayKey);
          }
        } else {
          room.sentReplayKey.delete(clientId);
        }
        ws.send(JSON.stringify({ type: 'state', state: snap }));
      }
    }
    this.cleanupEmptyRooms(now);
  }

  cleanupEmptyRooms(now = Date.now()) {
    for (const [code, room] of this.rooms.entries()) {
      if (room.clients.size > 0 || !room.emptySince) continue;
      const ttl = room.engine.phase === 'lobby' ? EMPTY_LOBBY_TTL_MS : EMPTY_ACTIVE_TTL_MS;
      if (now - room.emptySince >= ttl) {
        for (const cid of room.engine.humans.keys()) {
          if (!this.clientRoom.has(cid)) this.clientTokens.delete(cid);
        }
        room.engine.meetingBrain.clearPrefetch();
        this.rooms.delete(code);
      }
    }
  }

  getStats() {
    let onlineClients = 0;
    for (const r of this.rooms.values()) onlineClients += r.clients.size;
    return { rooms: this.rooms.size, onlineClients };
  }
}
