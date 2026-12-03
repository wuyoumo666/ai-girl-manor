import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { PLAYER_COLORS, PLAYER_HATS, QUICK_SHOUTS, ROLES, TICK_RATE } from '../shared/protocol.js';
import { detectThinkingSupport, fetchLlmModels, testLlmLatency } from './fastLlm.js';
import { normalizeRoomCode, RoomManager } from './roomManager.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PORT = Number(process.env.PORT || 3001);
const SERVER_STARTED_AT = Date.now();

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml'
};

function getLanUrls(port) {
  const urls = [`http://localhost:${port}`];
  for (const list of Object.values(os.networkInterfaces())) {
    for (const net of list || []) {
      if (net.family === 'IPv4' && !net.internal) urls.push(`http://${net.address}:${port}`);
    }
  }
  return urls;
}

function getClientIp(req) {
  if (process.env.TRUST_PROXY === '1') {
    const forwarded = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
    if (forwarded) return forwarded;
  }
  return req.socket?.remoteAddress || 'unknown';
}

// Lightweight per-IP sliding-window rate limiter for public HTTP API endpoints
const rateBuckets = new Map();
function allowApiRequest(ip, bucket, limit = 30, windowMs = 60000) {
  const now = Date.now();
  const key = `${bucket}:${ip}`;
  const stamps = (rateBuckets.get(key) || []).filter((t) => now - t < windowMs);
  if (stamps.length >= limit) {
    rateBuckets.set(key, stamps);
    return false;
  }
  stamps.push(now);
  rateBuckets.set(key, stamps);
  if (rateBuckets.size > 2000) {
    for (const [k, list] of rateBuckets.entries()) {
      if (!list.length || now - list[list.length - 1] >= windowMs) rateBuckets.delete(k);
    }
  }
  return true;
}

function sendJson(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}

function readJsonBody(req) {
  return new Promise((resolve) => {
    let body = '';
    req.on('data', (chunk) => {
      body += chunk.toString();
      if (body.length > 16384) req.destroy();
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(body || '{}'));
      } catch {
        resolve({});
      }
    });
  });
}

const roomManager = new RoomManager({
  defaultShareHostLlm: process.env.DEFAULT_SHARE_HOST_LLM === '1'
});

const server = http.createServer(async (req, res) => {
  const reqPath = (req.url || '/').split('?')[0];
  const ip = getClientIp(req);

  if (reqPath === '/healthz' || reqPath === '/health') {
    const stats = roomManager.getStats();
    sendJson(res, 200, {
      ok: true,
      rooms: stats.rooms,
      onlineClients: stats.onlineClients,
      uptimeSec: Math.floor((Date.now() - SERVER_STARTED_AT) / 1000)
    });
    return;
  }

  if (reqPath === '/api/info') {
    sendJson(res, 200, {
      roles: ROLES,
      colors: PLAYER_COLORS,
      hats: PLAYER_HATS,
      shouts: QUICK_SHOUTS
    });
    return;
  }

  if (reqPath === '/api/rooms' && req.method === 'GET') {
    sendJson(res, 200, { ok: true, rooms: roomManager.listPublicRooms() });
    return;
  }

  if (reqPath === '/api/rooms' && req.method === 'POST') {
    if (!allowApiRequest(ip, 'create_room', 20, 60000)) {
      sendJson(res, 429, { ok: false, error: '建房过于频繁，请稍后再试。' });
      return;
    }
    const body = await readJsonBody(req);
    const created = roomManager.createRoom({ isPublic: body.isPublic !== false });
    if (!created.ok) {
      sendJson(res, 503, created);
      return;
    }
    sendJson(res, 200, { ok: true, code: created.code, isPublic: created.isPublic });
    return;
  }

  if (reqPath === '/api/test-llm' && req.method === 'POST') {
    if (!allowApiRequest(ip, 'llm_api', 30, 60000)) {
      sendJson(res, 429, { ok: false, error: '请求过于频繁，请 1 分钟后再试。' });
      return;
    }
    const cfg = await readJsonBody(req);
    const result = await testLlmLatency(cfg);
    sendJson(res, 200, result);
    return;
  }

  if (reqPath === '/api/models' && req.method === 'POST') {
    if (!allowApiRequest(ip, 'llm_api', 30, 60000)) {
      sendJson(res, 429, { ok: false, error: '请求过于频繁，请 1 分钟后再试。' });
      return;
    }
    const cfg = await readJsonBody(req);
    const result = await fetchLlmModels(cfg);
    sendJson(res, 200, result);
    return;
  }

  if (reqPath === '/api/probe-thinking' && req.method === 'POST') {
    if (!allowApiRequest(ip, 'llm_api', 30, 60000)) {
      sendJson(res, 429, { ok: false, error: '请求过于频繁，请 1 分钟后再试。' });
      return;
    }
    const cfg = await readJsonBody(req);
    const result = await detectThinkingSupport(cfg);
    sendJson(res, 200, result);
    return;
  }

  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('AI Goose & Duck Manor server running. Run `npm run build` first.');
    return;
  }
  const safe = reqPath === '/' ? '/index.html' : reqPath;
  const full = path.resolve(DIST_DIR, '.' + safe);
  const rel = path.relative(DIST_DIR, full);
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  let stat;
  try {
    stat = fs.statSync(full);
  } catch {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  if (!stat.isFile()) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  const stream = fs.createReadStream(full);
  stream.on('error', () => {
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('File read error');
    } else {
      res.destroy();
    }
  });
  res.on('close', () => stream.destroy());
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  stream.pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws' });
let seq = 1;

wss.on('connection', (ws, req) => {
  const urlObj = new URL(req.url || '/ws', 'http://localhost');
  const requestedSid = String(urlObj.searchParams.get('sid') || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32);
  const authToken = String(urlObj.searchParams.get('token') || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 64);
  const clientId = requestedSid || `p_${seq++}_${Math.random().toString(36).slice(2, 6)}`;
  const requestedRoom = normalizeRoomCode(urlObj.searchParams.get('room') || '');
  const createFlag = urlObj.searchParams.get('create') === '1';
  const publicFlag = urlObj.searchParams.get('public') !== '0';

  const ip = getClientIp(req);
  let targetCode = requestedRoom;
  if (!targetCode || (createFlag && !roomManager.getRoom(targetCode))) {
    if (!allowApiRequest(ip, 'create_room', 20, 60000)) {
      ws.send(JSON.stringify({ type: 'room_error', error: '建房过于频繁，请稍后再试。' }));
      ws.close(4008, 'rate_limited');
      return;
    }
    const created = roomManager.createRoom({ isPublic: publicFlag, code: targetCode || null });
    if (!created.ok) {
      ws.send(JSON.stringify({ type: 'room_error', error: created.error }));
      ws.close(4008, 'room_limit');
      return;
    }
    targetCode = created.code;
  }

  const joined = roomManager.joinRoom(targetCode, clientId, ws, { authToken });
  if (!joined.ok) {
    ws.send(JSON.stringify({ type: 'room_error', code: joined.code || 'room_unavailable', error: joined.error }));
    ws.close(joined.code === 'auth_failed' ? 4003 : 4004, joined.code || 'room_unavailable');
    return;
  }

  const { room, human, authToken: issuedToken } = joined;
  ws.send(
    JSON.stringify({
      type: 'welcome',
      clientId,
      authToken: issuedToken,
      roomCode: room.code,
      isPublic: room.engine.isPublic,
      human: {
        name: human.name,
        color: human.color,
        hat: human.hat,
        persona: human.persona,
        spectator: Boolean(human.spectator)
      }
    })
  );

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    roomManager.handleMessage(clientId, msg, Date.now());
  });

  ws.on('close', () => {
    roomManager.leaveRoom(clientId, ws, Date.now());
  });
});

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.08, (now - lastTick) / 1000);
  lastTick = now;
  roomManager.stepAll(dt, now);
}, Math.round(1000 / TICK_RATE));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`《AI 娘庄园 · 推理对决》联机多房间服务已启动:`);
  for (const u of getLanUrls(PORT)) console.log(`  -> ${u}`);
});
