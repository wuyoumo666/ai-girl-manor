import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { isDuckRole, PLAYER_COLORS, PLAYER_HATS, QUICK_SHOUTS, ROLES, TICK_RATE } from '../shared/protocol.js';
import { detectThinkingSupport, fetchLlmModels, testLlmLatency } from './fastLlm.js';
import { ManorGameEngine } from './gameEngine.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DIST_DIR = path.join(ROOT_DIR, 'dist');
const PORT = Number(process.env.PORT || 3001);

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp'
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

const clients = new Map(); // sessionId -> { ws, id }
const engine = new ManorGameEngine((event) => {
  if (event.type === 'match_started' || event.type === 'match_ended') {
    const alive = engine.players.filter((p) => p.alive);
    const ducks = alive.filter((p) => isDuckRole(p.role)).length;
    console.log(
      `[MANOR] ${event.type} | alive=${alive.length}(ducks=${ducks})${
        event.summary ? ` winner=${event.summary.winner} reason=${event.summary.reason}` : ''
      }`
    );
  } else if (event.type === 'kill') {
    console.log(
      `[MANOR] kill | ${event.killerName} -> ${event.victimName} @${event.roomName} lightsOut=${Boolean(
        event.lightsOut
      )} stack=${Boolean(event.isStackKill)}(${(event.stackNames || []).join(',')}) witnesses=[${(
        event.witnessNames || []
      ).join(',')}]`
    );
  } else if (event.type === 'morph_fx') {
    console.log(`[SKILL] morph | ${event.playerId} -> disguisedAs ${event.disguisedAs}`);
  } else if (event.type === 'inspect_fx') {
    console.log(`[SKILL] inspect | detective=${event.detectiveId} -> ${event.targetName} hasBlood=${event.hasBlood}`);
  } else if (event.type === 'bomb_planted') {
    console.log(`[SKILL] bomb_planted | ${event.planterName} -> ${event.targetName}`);
  } else if (event.type === 'bomb_passed') {
    console.log(`[SKILL] bomb_passed | ${event.fromName} -> ${event.toName}`);
  } else if (event.type === 'bomb_exploded') {
    console.log(`[SKILL] bomb_exploded | victim=${event.victimName} planter=${event.planterName} @${event.roomName}`);
  } else if (event.type === 'pelican_swallow') {
    console.log(`[SKILL] pelican_swallow | ${event.pelicanName} ate ${event.victimName} @${event.roomName}`);
  } else if (event.type === 'pelican_release') {
    console.log(`[SKILL] pelican_release | ${event.pelicanName} died -> freed=[${(event.freedNames || []).join(',')}]`);
  } else if (event.type === 'vent') {
    console.log(
      `[SKILL] vent | ${event.playerName || event.playerId} ${event.fromRoom || ''}->${event.toRoom || ''} witnesses=[${(
        event.witnessNames || []
      ).join(',')}]`
    );
  } else if (event.type === 'meeting_alert') {
    console.log(
      `[MANOR] meeting_alert | reason=${event.reason} by=${event.reporterName} victim=${event.victimName || '-'} @${event.location}`
    );
  } else if (event.type === 'sheriff_misfire') {
    console.log(`[MANOR] sheriff_misfire | ${event.sheriffName} x ${event.targetName} @${event.roomName || ''}`);
  } else if (event.type === 'meeting_speech' && event.text) {
    console.log(`[SPEECH] ${event.speakerName}(${event.source || 'human'}): ${event.text}`);
  } else if (event.type === 'eject_result' && event.result) {
    const tStr = (event.result.voteTotals || []).map((v) => `${v.targetName}:${v.count}`).join(' ');
    console.log(`[EJECT] ${event.result.title} | votes=[${tStr}]`);
  }
  // Server log keeps the full event; each socket only gets what that viewer may know.
  for (const [clientId, { ws }] of clients.entries()) {
    if (ws.readyState !== 1) continue;
    const view = engine.filterEventFor(event, clientId);
    if (view) ws.send(JSON.stringify({ type: 'event', event: view }));
  }
});

const server = http.createServer(async (req, res) => {
  const reqPath = (req.url || '/').split('?')[0];
  if (reqPath === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(
      JSON.stringify({
        urls: getLanUrls(PORT),
        roles: ROLES,
        colors: PLAYER_COLORS,
        hats: PLAYER_HATS,
        shouts: QUICK_SHOUTS
      })
    );
    return;
  }

  if (reqPath === '/api/test-llm' && req.method === 'POST') {
    const cfg = await readJsonBody(req);
    const result = await testLlmLatency(cfg);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return;
  }

  if (reqPath === '/api/models' && req.method === 'POST') {
    const cfg = await readJsonBody(req);
    const result = await fetchLlmModels(cfg);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return;
  }

  if (reqPath === '/api/probe-thinking' && req.method === 'POST') {
    const cfg = await readJsonBody(req);
    const result = await detectThinkingSupport(cfg);
    res.writeHead(200, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(result));
    return;
  }

  if (!fs.existsSync(DIST_DIR)) {
    res.writeHead(200, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('AI Goose & Duck Manor server running. Run `npm run build` first.');
    return;
  }
  const safe = reqPath === '/' ? '/index.html' : reqPath;
  const full = path.resolve(DIST_DIR, '.' + safe);
  if (!full.startsWith(DIST_DIR) || !fs.existsSync(full)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
  fs.createReadStream(full).pipe(res);
});

const wss = new WebSocketServer({ server, path: '/ws' });
let seq = 1;

wss.on('connection', (ws, req) => {
  const urlObj = new URL(req.url || '/ws', 'http://localhost');
  const requestedSid = String(urlObj.searchParams.get('sid') || '')
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32);
  const clientId = requestedSid || `p_${seq++}_${Math.random().toString(36).slice(2, 6)}`;

  // Replace stale socket on fast reconnect
  const prev = clients.get(clientId);
  if (prev && prev.ws !== ws && prev.ws.readyState === 1) {
    prev.ws.close(1000, 'reconnected');
  }

  clients.set(clientId, { ws, id: clientId });
  const human = engine.registerHuman(clientId, {});
  ws.send(
    JSON.stringify({
      type: 'welcome',
      clientId,
      human: { name: human.name, color: human.color, hat: human.hat, persona: human.persona },
      urls: getLanUrls(PORT)
    })
  );

  ws.on('message', (raw) => {
    let msg;
    try {
      msg = JSON.parse(raw.toString());
    } catch {
      return;
    }
    engine.handleClientMessage(clientId, msg, Date.now());
  });

  ws.on('close', () => {
    const cur = clients.get(clientId);
    if (cur && cur.ws === ws) {
      clients.delete(clientId);
      engine.markHumanDisconnected(clientId, Date.now());
    }
  });
});

let lastTick = Date.now();
setInterval(() => {
  const now = Date.now();
  const dt = Math.min(0.08, (now - lastTick) / 1000);
  lastTick = now;

  engine.step(dt, now);
  for (const [clientId, { ws }] of clients.entries()) {
    if (ws.readyState !== 1) continue;
    ws.send(JSON.stringify({ type: 'state', state: engine.getSnapshotFor(clientId, now) }));
  }
}, Math.round(1000 / TICK_RATE));

server.listen(PORT, '0.0.0.0', () => {
  console.log(`《AI 娘庄园 · 推理对决》服务已启动:`);
  for (const u of getLanUrls(PORT)) console.log(`  -> ${u}`);
});
