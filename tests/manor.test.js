import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  BELL_POINT,
  CCTV_CAMERAS,
  CRISIS_VALVES,
  DOORS,
  getRoomAt,
  POWER_BOX,
  ROOM_ANCHORS,
  ROOMS,
  SECURITY_DESK,
  TABLE_SPAWNS,
  TASKS,
  VENTS,
  WAYPOINTS,
  WINDOWS
} from '../shared/manorMap.js';
import {
  BOMB_FUSE_SEC,
  EMERGENCY_COOLDOWN_SEC,
  isDuckRole,
  MODEL_TEST_TIMEOUT_MS,
  OPENING_KILL_LOCK_SEC,
  PLAYER_COLORS,
  PLAYER_RADIUS,
  RECONNECT_GRACE_MS
} from '../shared/protocol.js';
import {
  canPlayerSeePoint,
  dist2D,
  isSegmentClear,
  isWithinReach,
  resolveBodyCollisions,
  resolveWallCollision
} from '../server/physics.js';
import { findPath2D, stepAIRoam, updateWitnessLog } from '../server/aiMotion.js';
import {
  buildCompactContext,
  buildPublicRoleRules,
  buildSpeechSystemPrompt,
  buildVoteSystemPrompt,
  extractAccusedTargets,
  extractDeclaredVote,
  extractLiveSpeechPreview,
  MAX_FOLLOWUP_SPEECHES,
  sanitizeDeadRouteRequests,
  sanitizeSelfConfession,
  selectNextFollowUpSpeaker
} from '../server/aiMeeting.js';
import { getPersonaTraits, initRoundPlaybook } from '../server/aiMemory.js';
import {
  buildDuckHuddleOptions,
  buildReplyOptions,
  buildRoamInteractionOptions,
  canChatMutually,
  cleanCompleteRoamLine,
  isAlreadyTogether,
  isDuckHuddleSafe,
  stepAIRoamChat,
  syncActionWithChat
} from '../server/aiRoamChat.js';
import {
  buildPriorRoundsSummary,
  buildSpatialRadar,
  detectTranscriptContradictions,
  isSafeDuckKill,
  isSafeDuckVent,
  recordRoundMemory
} from '../server/aiMemory.js';
import { buildTacticalOptions, buildTacticalSystemPrompt, detectTacticalTrigger, interpretWhisperOrder, triggerFastTacticalDecision } from '../server/aiTactical.js';
import { ManorGameEngine } from '../server/gameEngine.js';
import { RoomManager } from '../server/roomManager.js';
import {
  detectThinkingSupport,
  fastSingleCompletion,
  fetchLlmModels,
  resolveSafeHost,
  setDnsLookupForTest,
  streamChatCompletion,
  testLlmLatency,
  validateSafeBaseUrl
} from '../server/fastLlm.js';

test('Model connection test and streamed gameplay accept a pasted Bearer prefix', async t => {
  const cfg = { baseUrl: 'https://api.deepseek.com/chat/completions', model: 'deepseek-flash', apiKey: '  Bearer fixture-token  ' };
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const body = JSON.parse(options.body);
    calls.push({ url: String(url), stream: body.stream, thinking: body.thinking });
    if (options.headers.Authorization !== 'Bearer fixture-token') return new Response(null, { status: 401 });
    if (body.stream) return new Response('data: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n');
    return Response.json({ choices: [{ message: { content: '好' } }] });
  });
  const check = await testLlmLatency(cfg);
  assert.equal(check.ok, true, check.error);
  assert.equal((await streamChatCompletion(cfg, [])).content, '好');
  assert.deepEqual(calls.map(c => c.stream), [false, true]);
  assert.ok(calls.every(c => c.url === cfg.baseUrl && c.thinking?.type === 'disabled'));
});

test('Connection check explains a rejected key and rejects empty success responses', async t => {
  const cfg = { baseUrl: 'https://example.invalid/v1', model: 'fixture', apiKey: 'fixture-token' };
  const responses = [new Response('fixture-token', { status: 401 }), Response.json({ choices: [] })];
  t.mock.method(globalThis, 'fetch', async () => responses.shift());
  const denied = await testLlmLatency(cfg);
  assert.equal(denied.ok, false);
  assert.match(denied.error, /401.*密钥/);
  assert.doesNotMatch(denied.error, /fixture-token/);
  const empty = await testLlmLatency(cfg);
  assert.equal(empty.ok, false);
});

test('Model check accepts a slow reply and distinguishes its deadline from a gateway timeout', async t => {
  const cfg = { baseUrl: 'http://fixture.invalid/v1', model: 'fixture', apiKey: 'fixture' };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const fetchMock = t.mock.method(globalThis, 'fetch', (_url, { signal }) => new Promise((resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    setTimeout(() => resolve(Response.json({ choices: [{ message: { content: '好' } }] })), 8000);
  }));
  const slow = testLlmLatency(cfg);
  t.mock.timers.tick(8000);
  assert.equal((await slow).sample, '好');
  fetchMock.mock.mockImplementation((_url, { signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  }));
  const stalled = testLlmLatency(cfg);
  t.mock.timers.tick(MODEL_TEST_TIMEOUT_MS);
  assert.match((await stalled).error, /游戏已等待 30 秒/);
  fetchMock.mock.mockImplementation(async () => new Response(null, { status: 504 }));
  assert.match((await testLlmLatency(cfg)).error, /HTTP 504.*网关/);
});

test('Every Manor waypoint edge is 100% obstacle-free (clears walls and central round table)', () => {
  const map = new Map(WAYPOINTS.map((w) => [w.id, w]));
  for (const wp of WAYPOINTS) {
    for (const nbId of wp.neighbors) {
      const nb = map.get(nbId);
      assert.ok(nb, `Missing neighbor ${nbId}`);
      const clear = isSegmentClear(wp.x, wp.y, nb.x, nb.y, PLAYER_RADIUS * 0.6, true);
      assert.equal(clear, true, `Blocked manor edge: ${wp.id} -> ${nb.id}`);
    }
  }
});

test('Wall collision & player-to-player solid body separation work accurately', () => {
  const pushed = resolveWallCollision(5, 5, PLAYER_RADIUS);
  assert.ok(pushed.x >= 44 + PLAYER_RADIUS && pushed.y >= 44 + PLAYER_RADIUS);

  const a = { alive: true, x: 900, y: 900 };
  const b = { alive: true, x: 902, y: 900 };
  resolveBodyCollisions([a, b], PLAYER_RADIUS);
  assert.ok(Math.hypot(b.x - a.x, b.y - a.y) >= PLAYER_RADIUS * 1.5);
});

test('Dynamic vision respects walls and shrinks sharply during lights-out sabotage for Geese (not Ducks)', () => {
  const goose = { alive: true, role: 'goose', x: 1000, y: 710 };
  const duck = { alive: true, role: 'duck', x: 1000, y: 710 };
  // Point 300px away in open Dining Hall (clear of central Round Table at 1290,910)
  assert.equal(canPlayerSeePoint(goose, 1300, 710, false), true);
  assert.equal(canPlayerSeePoint(goose, 1300, 710, true), false); // Blinded by lights out!
  assert.equal(canPlayerSeePoint(duck, 1300, 710, true), true); // Duck sees in the dark!
  // Through solid wall between Dining Hall (x=920..1660) and Gallery (x=540..860)
  assert.equal(canPlayerSeePoint(duck, 700, 710, false), false);
});

test('2D pathfinder routes smoothly from Library to Electrical across the manor', () => {
  const path = findPath2D(260, 140, POWER_BOX.x, POWER_BOX.y);
  assert.ok(path.length >= 4);
  assert.equal(path.at(-1).x, POWER_BOX.x);
});

test('Official Sheriff misfire on an innocent Goose kills BOTH Sheriff and Goose', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('h1', { name: '警长测试', spectator: false });
  engine.startMatch(1000);
  const sheriff = engine.players[0];
  const goose = engine.players[1];
  sheriff.role = 'sheriff';
  goose.role = 'goose';
  sheriff.x = 1000;
  sheriff.y = 950;
  goose.x = 1030;
  goose.y = 950;

  const afterLock = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  const ok = engine.tryKill(sheriff, goose, afterLock);
  assert.equal(ok, true);
  assert.equal(sheriff.alive, false, 'Sheriff must die when misfiring on innocent Goose');
  assert.equal(goose.alive, false, 'Innocent Goose also dies on Sheriff misfire (official GGD double-kill)');
  assert.equal(engine.bodies.length, 2, 'Double-kill leaves 2 drumstick bodies');
});

test('Canadian Goose trap forces the Duck killer to auto-report 1 second after killing', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('h1', { name: '坏鸭测试', spectator: false });
  engine.startMatch(1000);
  const duck = engine.players[0];
  const canadian = engine.players[1];
  duck.role = 'duck';
  canadian.role = 'canadian';
  engine.players.slice(2).forEach((p) => (p.role = 'goose'));

  duck.x = 1000;
  duck.y = 950;
  canadian.x = 1030;
  canadian.y = 950;

  const killAt = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(duck, canadian, killAt), true);
  assert.equal(canadian.alive, false);
  assert.ok(engine.pendingCanadianReport);

  // 1.1s later -> engine automatically triggers meeting reported by the killer!
  engine.step(0.033, killAt + 1100);
  assert.equal(engine.phase, 'alert');
  assert.equal(engine.meeting.reporterId, duck.id);
  assert.equal(engine.meeting.victimName, canadian.name);
});

test('Dodo voted out in Round-Table meeting wins solo immediately; Duck vent & lights-out work', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('h1', { name: '呆呆测试', spectator: false });
  engine.startMatch(1000);
  const dodo = engine.players[0];
  const duck = engine.players[1];
  dodo.role = 'dodo';
  duck.role = 'duck';
  engine.players.slice(2).forEach((p) => (p.role = 'goose'));

  // Test Duck Vent teleport
  duck.x = VENTS[0].x;
  duck.y = VENTS[0].y;
  assert.equal(engine.useVent(duck, VENTS[0], 5000), true);
  assert.equal(duck.x, VENTS[1].x);

  // Start meeting & vote out Dodo
  engine.startMeeting(engine.players[2], 'bell', '', '红毯宴会厅', 15000);
  engine.phase = 'vote';
  engine.phaseEndsAt = 40000;
  for (const p of engine.players) {
    engine.castVote(p.id, dodo.id, 16000);
  }
  assert.equal(engine.phase, 'eject');
  assert.equal(engine.ejectResult.dodoWinner.id, dodo.id);

  // After eject animation finishes -> Dodo solo win!
  engine.step(0.033, 25000);
  assert.equal(engine.phase, 'ended');
  assert.equal(engine.summary.winner, 'dodo');
});

test('Per-player independent API config isolates keys, assigns unique outfits, and handles reconnect', () => {
  const engine = new ManorGameEngine();
  const h1 = engine.registerHuman('sid_host', {
    name: '房主大鹅',
    llmConfig: { enabled: true, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'key-1' }
  });
  const h2 = engine.registerHuman('sid_guest', {
    name: '好友二鹅',
    llmConfig: { enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-turbo', apiKey: 'key-2' }
  });
  assert.equal(engine.hostId, 'sid_host');
  assert.notEqual(h1.color, h2.color, 'Each coach must get a distinct default color');
  assert.notEqual(h1.hat, h2.hat, 'Each coach must get a distinct default hat');

  // Guest cannot alter host room rules or start match, while keeping their own independent API!
  assert.equal(engine.updateLobbySettings({ totalPlayers: 7 }, 'sid_host'), true);
  assert.equal(engine.updateLobbySettings({ totalPlayers: 5 }, 'sid_guest'), false);
  assert.equal(engine.totalPlayers, 7);
  assert.equal(engine.startMatch('sid_guest', 1000).ok, false);

  // Snapshot must expose model labels without ever leaking apiKey!
  const snap = engine.getSnapshotFor('sid_guest', 1000);
  assert.equal(JSON.stringify(snap).includes('key-1'), false, 'Must NEVER leak host API key');
  assert.equal(JSON.stringify(snap).includes('key-2'), false, 'Must NEVER leak guest API key');
  assert.equal(snap.humans.find((h) => h.id === 'sid_host').llmLabel, 'deepseek-chat');
  assert.equal(snap.humans.find((h) => h.id === 'sid_guest').llmLabel, 'qwen-turbo');

  // Host starts match -> both coaches spawn autonomous AI fighters with their own API config!
  assert.equal(engine.startMatch('sid_host', 1000).ok, true);
  const p1 = engine.players.find((p) => p.id === 'sid_host');
  const p2 = engine.players.find((p) => p.id === 'sid_guest');
  assert.equal(p1.isAI, true);
  assert.equal(p2.isAI, true);
  assert.equal(engine.getPlayerLlmConfig(p1).model, 'deepseek-chat');
  assert.equal(engine.getPlayerLlmConfig(p2).model, 'qwen-turbo');

  // Brief disconnect stays alive during 45s reconnect grace period
  engine.markHumanDisconnected('sid_guest', 2000);
  engine.step(0.033, 5000);
  assert.equal(p2.alive, true);
  engine.registerHuman('sid_guest', { name: '好友二鹅' });
  assert.equal(engine.humans.get('sid_guest').connected, true);
});

test('Coach secret whisper works once per round and steers AI both in roam and Round-Table voting', async () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_h1', { name: '教练一号' });
  engine.startMatch(1000);
  const myAI = engine.players.find((p) => p.id === 'sid_h1');
  const target = engine.players.find((p) => p.id !== 'sid_h1');
  myAI.role = 'goose';
  assert.equal(myAI.whispersLeft, 1);

  // 1st whisper succeeds and immediately steers roam tactical action!
  const r1 = engine.sendCoachWhisper('sid_h1', `立刻去拍铃报警，这轮全员投${target.name}！`, 5000);
  assert.equal(r1.ok, true);
  assert.equal(myAI.whispersLeft, 0);
  engine.step(0.033, 5050);
  assert.equal(myAI.ai.tactical.action, 'call_bell');

  // 2nd whisper in the same round MUST be rejected (refresh happens only when the next roam starts)!
  const r2 = engine.sendCoachWhisper('sid_h1', '再传一次试试', 6000);
  assert.equal(r2.ok, false);

  // When Round-Table starts, AI honors the Coach's whisper in speech & vote!
  engine.startMeeting(myAI, 'bell', '', '红毯宴会厅', 15000);
  engine.phase = 'discuss';
  const votes = await engine.meetingBrain.decideAllVotesParallel([myAI], engine);
  assert.equal(votes[0].targetName, target.name, 'AI must honor coach whisper target in voting');
});

test('Parallel post-speech fast vote updates AI decision after late human accusation; stream preview hides thoughts', async () => {
  assert.equal(
    extractLiveSpeechPreview('发言：我刚才看见Claude钻密道了！\n心声：其实我是警长'),
    '我刚才看见Claude钻密道了！'
  );

  const engine = new ManorGameEngine();
  engine.registerHuman('sid_h1', { name: '人类侦探' });
  engine.startMatch(1000);
  const human = engine.players.find((p) => p.id === 'sid_h1');
  const aiGoose = engine.players.find((p) => p.isAI && p.role === 'goose') || engine.players.find((p) => p.isAI);
  const suspect = engine.players.find((p) => p.id !== human.id && p.id !== aiGoose.id);
  aiGoose.role = 'goose';

  engine.startMeeting(aiGoose, 'bell', '', '红毯宴会厅', 15000);
  engine.phase = 'discuss';
  // Late human speech drops hard evidence naming suspect
  engine.handleHumanMeetingSpeech(
    human.id,
    `我是警长鹅！亲眼看见${suspect.name}钻密道站烤鹅腿旁边，铁证如山全员投${suspect.name}！`,
    16000
  );

  const votes = await engine.meetingBrain.decideAllVotesParallel([aiGoose], engine);
  assert.equal(votes.length, 1);
  assert.equal(votes[0].targetName, suspect.name, 'AI fast vote must react to late human evidence');
});

test('Duck door lock blocks movement and sightline across doorway until expiry', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_d', { name: '坏鸭锁门' });
  engine.startMatch(1000);
  const duck = engine.players.find((p) => p.id === 'sid_d');
  duck.role = 'duck';
  // Place duck near Library<->Dining door (door_lib at x:890..1030, y:608..632)
  duck.x = 960;
  duck.y = 550;

  assert.equal(engine.triggerDoorLock(duck, 2000), true);
  const closed = engine.getClosedDoors(2500);
  assert.equal(closed.length, 1);
  assert.equal(closed[0].id, 'door_lib');

  // Vision across locked Library doorway must be blocked!
  assert.equal(canPlayerSeePoint({ alive: true, role: 'goose', x: 960, y: 550 }, 960, 700, false, closed), false);
  // Movement across locked doorway must be stopped by solid collision!
  const pushed = resolveWallCollision(960, 620, PLAYER_RADIUS, closed);
  assert.ok(pushed.y <= 608 - PLAYER_RADIUS || pushed.y >= 632 + PLAYER_RADIUS);
});

test('CCTV Security Desk reveals players at distant camera and activates red camera LEDs', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_sec', { name: '保安大鹅' });
  engine.startMatch(1000);
  const viewer = engine.players.find((p) => p.id === 'sid_sec');
  const other = engine.players.find((p) => p.id !== 'sid_sec');
  viewer.role = 'goose';
  viewer.x = SECURITY_DESK.x;
  viewer.y = SECURITY_DESK.y;

  // Put other player in Kitchen right under cam_kitchen (index 1)
  const kitchenCam = CCTV_CAMERAS[1];
  other.x = kitchenCam.x + 30;
  other.y = kitchenCam.y;

  // Before opening CCTV: cannot see Kitchen from Study
  const snapBefore = engine.getSnapshotFor('sid_sec', 2000);
  assert.equal(snapBefore.camerasActive, false);
  assert.equal(snapBefore.players.find((p) => p.id === other.id).visible, false);

  // Open CCTV cam 1 (Kitchen) -> sees player in Kitchen & lights up camerasActive!
  assert.equal(engine.setWatchingCams('sid_sec', 1), true);
  const snapCam = engine.getSnapshotFor('sid_sec', 2100);
  assert.equal(snapCam.camerasActive, true);
  assert.equal(snapCam.players.find((p) => p.id === other.id).visible, true);
});

test('Displayed task bar updates in batches of 4 tasks and watching a task never reveals fake tasks', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_h', { name: '演戏坏鸭' });
  engine.startMatch(1000);
  const duck = engine.players.find((p) => p.id === 'sid_h');
  const aiGoose = engine.players.find((p) => p.isAI && p.id !== duck.id);
  duck.role = 'duck';
  aiGoose.role = 'goose';
  engine.players.forEach((p) => {
    if (p !== duck) p.role = 'goose';
  });

  // Completing 1, 2, 3 tasks keeps displayed taskRatio at 0; 4th task makes it jump!
  const gTasks = aiGoose.tasks;
  for (let i = 0; i < 3; i++) {
    aiGoose.completedTasks.add(gTasks[i]);
    assert.equal(engine.getDisplayedTaskProgressRatio(), 0, `Displayed task bar must stay 0 after ${i + 1} tasks`);
  }
  aiGoose.completedTasks.add(gTasks[3]);
  assert.ok(engine.getDisplayedTaskProgressRatio() > 0, 'Displayed task bar jumps once 4 tasks are completed');

  // Watching Duck stand at a task does NOT give Goose fake-task hard proof!
  const task = TASKS[0];
  duck.x = task.x;
  duck.y = task.y;
  aiGoose.x = task.x + 80;
  aiGoose.y = task.y;
  duck.doingTaskId = task.id;
  updateWitnessLog(aiGoose, engine, 2000);
  duck.doingTaskId = null;
  updateWitnessLog(aiGoose, engine, 4700);
  assert.equal(aiGoose.getTopHardSuspect(), null, 'Tasks can no longer be used to auto-detect fake-task Ducks');
});

test('Built-in AI Duck actively hunts and kills isolated Goose without jitter, then flees to vent', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_duck', { name: '内置坏鸭' });
  engine.startMatch(1000);
  const duck = engine.players.find((p) => p.id === 'sid_duck');
  const prey = engine.players.find((p) => p.id !== 'sid_duck');
  duck.role = 'duck';
  prey.role = 'goose';
  // Move everyone else far away in Garden so prey is isolated in Library
  for (const p of engine.players) {
    if (p.id !== duck.id && p.id !== prey.id) {
      p.role = 'goose';
      p.x = 1000;
      p.y = 1200;
    }
  }
  duck.x = 220;
  duck.y = 140;
  prey.x = 360;
  prey.y = 140;

  // Step up to 5 seconds after opening kill lock -> Duck must close distance and kill prey!
  let t = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  for (let i = 0; i < 150; i++) {
    t += 33;
    engine.step(0.033, t);
    if (!prey.alive) break;
  }
  assert.equal(prey.alive, false, 'Built-in Duck AI must actively chase and kill isolated Goose');
  assert.ok(duck.ai.fleeAfterKillUntil > t, 'Duck must immediately switch to vent-escape mode after killing');
});

test('Spatial radar + numbered tactical menu gives Duck legal ambush_kill choice with vent escape info', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_d', { name: '战术坏鸭' });
  engine.startMatch(1000);
  const duck = engine.players.find((p) => p.id === 'sid_d');
  const prey = engine.players.find((p) => p.id !== 'sid_d');
  duck.role = 'duck';
  prey.role = 'goose';
  for (const p of engine.players) {
    if (p.id !== duck.id && p.id !== prey.id) {
      p.role = 'goose';
      p.x = 200;
      p.y = 1250;
    }
  }
  // Duck & prey isolated in Conservatory (near v_con -> v_cha Chapel!)
  duck.x = 2280;
  duck.y = 300;
  prey.x = 2340;
  prey.y = 300;

  const now = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  const radar = buildSpatialRadar(duck, engine, now);
  assert.equal(radar.isolatedPrey?.id, prey.id);
  const options = buildTacticalOptions(duck, engine, radar, now);
  assert.ok(options.length >= 3 && options.length <= 5);
  assert.equal(options[0].action, 'ambush_kill');
  assert.ok(options[0].desc.includes('古堡礼拜堂'), 'Option description must include vent escape destination');
});

test('Round-Table auto lie detector catches route contradictions and cross-round memory flags Duck defenders', async () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_g', { name: '侦探鹅' });
  engine.startMatch(1000);
  const goose = engine.players.find((p) => p.id === 'sid_g');
  const liar = engine.players.find((p) => p.id !== 'sid_g');
  const defender = engine.players.find((p) => p.id !== 'sid_g' && p.id !== liar.id);
  goose.role = 'goose';
  liar.role = 'duck';
  defender.role = 'goose';

  // Goose witnessed liar in Kitchen 10s ago
  const now = Date.now();
  goose.ai.sightings = [{ name: liar.name, room: '庄园厨房', at: now - 10000 }];

  engine.startMeeting(goose, 'bell', '', '红毯宴会厅', now);
  engine.phase = 'discuss';
  engine.meeting.transcript.push(
    { speakerId: liar.id, speakerName: liar.name, text: '我一直在古典图书馆认真做任务，绝对不是我！' },
    { speakerId: defender.id, speakerName: defender.name, text: `我觉得${liar.name}偏保，别投他，先听别人说。` }
  );

  const lies = detectTranscriptContradictions(goose, engine, now + 500);
  assert.equal(lies.length, 1);
  assert.equal(lies[0].targetName, liar.name);

  // Goose automatically votes out the caught liar!
  const votes = await engine.meetingBrain.decideAllVotesParallel([goose], engine);
  assert.equal(votes[0].targetName, liar.name);

  // After liar (Duck) is ejected, cross-round memory flags defender!
  recordRoundMemory(engine, { ejected: true, victimName: liar.name, roleId: 'duck' });
  assert.ok(
    goose.ai.roundMemory.some((m) => m.includes(defender.name) && m.includes(liar.name)),
    'Cross-round memory must remember who defended the ejected Duck'
  );
});

test('Official GGD rules: lights-out blocks bell & CCTV, 1-bell limit, door reset on meeting, 1v1 Sheriff duel continues', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_h', { name: '规则测试鹅', persona: '暴躁老哥爱喷人，口癖少装蒜' });
  engine.startMatch(1000);

  const goose = engine.players.find((p) => p.id === 'sid_h');
  const duck = engine.players.find((p) => p.id !== 'sid_h');
  const sheriff = engine.players.find((p) => p.id !== 'sid_h' && p.id !== duck.id);
  goose.role = 'goose';
  duck.role = 'duck';
  sheriff.role = 'sheriff';
  engine.players.forEach((p) => {
    if (p !== goose && p !== duck && p !== sheriff) p.role = 'goose';
  });

  // Custom persona synced onto fighter!
  assert.equal(goose.persona, '暴躁老哥爱喷人，口癖少装蒜');

  // Stand at bell & test opening emergency cooldown
  goose.x = BELL_POINT.x;
  goose.y = BELL_POINT.y;
  assert.equal(engine.ringEmergencyBell(goose, 5000), false, 'Cannot ring bell during opening emergency cooldown');

  // Trigger Lights Out + Door Lock -> bell & CCTV must both be blocked!
  const afterCd = 1000 + (EMERGENCY_COOLDOWN_SEC + 20) * 1000;
  assert.equal(engine.triggerLightsOut(duck, afterCd), true);
  assert.equal(engine.triggerDoorLock(duck, afterCd), true);
  assert.equal(engine.ringEmergencyBell(goose, afterCd + 1000), false, 'Official GGD: CANNOT ring bell during Lights Out!');
  goose.x = SECURITY_DESK.x;
  goose.y = SECURITY_DESK.y;
  assert.equal(engine.setWatchingCams('sid_h', 0), false, 'Official GGD: CCTV is offline during Lights Out!');

  // Fix lights -> now ringing bell succeeds once, clears door locks, and consumes the player 1-bell allowance!
  goose.x = POWER_BOX.x;
  goose.y = POWER_BOX.y;
  assert.equal(engine.completePowerFix('sid_h', afterCd + 2000), true);
  goose.x = BELL_POINT.x;
  goose.y = BELL_POINT.y;
  assert.equal(engine.ringEmergencyBell(goose, afterCd + 2500), true);
  assert.equal(engine.doorLocks.size, 0, 'Meeting must clear all locked doors');
  assert.equal(goose.meetingsLeft, 0, 'Each player only has 1 emergency bell per match');

  // Resume roam and test 1 Duck vs 1 Sheriff endgame protection (must NOT auto-award Duck win!)
  engine.phase = 'roam';
  engine.roamStartedAt = afterCd + 5000;
  for (const p of engine.players) {
    if (p !== duck && p !== sheriff) p.alive = false;
  }
  assert.equal(engine.checkWinConditions(afterCd + 6000), false, '1 Duck vs 1 Sheriff must continue so Sheriff can duel!');
  // Replace Sheriff with regular Goose -> 1 Duck vs 1 Goose ends immediately for Duck!
  sheriff.role = 'goose';
  assert.equal(engine.checkWinConditions(afterCd + 6500), true);
  assert.equal(engine.summary.winner, 'duck');
});

test('AI proximity roam chat bubbles up, records memory for Round-Table, and triggers natural 1-turn reply', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_c', { name: '社交鹅' });
  engine.startMatch(1000);
  const a = engine.players[0];
  const b = engine.players[1];
  const far = engine.players[2];
  a.role = 'goose';
  b.role = 'goose';
  far.role = 'goose';
  engine.players[3].role = 'duck';
  a.x = 1040;
  a.y = 340;
  b.x = 1140;
  b.y = 340;
  far.x = 1750;
  far.y = 1320;
  for (const p of engine.players.slice(3)) {
    p.x = 220;
    p.y = 1200;
  }

  // Step roam past initial 4.5s quiet window -> A initiates proximity chat to B
  const t1 = 1000 + 6000;
  engine.step(0.033, t1);
  assert.ok(engine.roamChatLog.length >= 1, 'Nearby AI should initiate roam proximity chat');
  const firstChat = engine.roamChatLog[0];
  assert.ok(a.ai.roamChats.length >= 1 && b.ai.roamChats.length >= 1, 'Both nearby AIs remember the roam chat');
  assert.equal(far.ai.roamChats.length, 0, 'Distant AI across manor must NOT hear proximity chat');

  // Snapshot for nearby coach includes roamChats, snapshot for distant player does NOT
  const snapNear = engine.getSnapshotFor(a.id, t1 + 100);
  const snapFar = engine.getSnapshotFor(far.id, t1 + 100);
  assert.ok(snapNear.roamChats.some((c) => c.id === firstChat.id));
  assert.equal(snapFar.roamChats.length, 0);

  // 2.2s later -> target AI automatically replies!
  engine.step(0.033, t1 + 2300);
  assert.ok(engine.roamChatLog.length >= 2, 'Target AI should reply to nearby chat within ~2s');
});

test('Instant eyewitness catches face-kill & vent immediately (never evicted by casual sightings) and votes killer out', async () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_w', { name: '目击好鹅' });
  engine.startMatch(1000);
  const witness = engine.players[0];
  const duck = engine.players[1];
  const victim = engine.players[2];
  witness.role = 'goose';
  duck.role = 'duck';
  victim.role = 'goose';
  engine.players.slice(3).forEach((p) => {
    p.role = 'goose';
    p.x = 200;
    p.y = 1250;
  });

  // Witness stands 220px away in open Dining Hall (y=710, completely clear of Round Table!) watching Duck kill Victim
  witness.x = 1020;
  witness.y = 710;
  duck.x = 1240;
  duck.y = 710;
  victim.x = 1270;
  victim.y = 710;

  const killAt = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(duck, victim, killAt), true);

  // Immediately on the same millisecond (no 950ms scan wait!), Witness holds hard kill proof!
  assert.ok(
    witness.hardClues.some((c) => c.target === duck.name && c.score >= 100),
    'Witness must immediately record hard eyewitness proof when seeing a kill'
  );
  assert.ok(duck.ai.exposedTo.includes(witness.name), 'Duck knows who witnessed the kill');

  // Flood 15 casual sightings -> hardClues MUST survive and never be evicted!
  for (let i = 0; i < 15; i++) {
    witness.addClue(`在红毯宴会厅擦肩而过见到路人${i}`, `路人${i}`, 0, killAt + i * 100);
  }
  const aliveOthers = engine.players.filter((p) => p.alive && p.id !== witness.id).map((p) => p.name);
  assert.equal(witness.getTopHardSuspect(aliveOthers), duck.name, 'Hard kill clue must survive casual clue overflow');

  // Round-Table speech & vote MUST immediately call out and vote out the killer!
  engine.reportBody(witness, engine.bodies[0], killAt + 200);
  engine.phase = 'discuss';
  const speech = engine.meetingBrain.runLocalDebate(witness, engine, aliveOthers);
  assert.ok(speech.speech.includes(duck.name), 'Eyewitness speech must explicitly name the killer');
  const votes = await engine.meetingBrain.decideAllVotesParallel([witness], engine);
  assert.equal(votes[0].targetName, duck.name, 'Eyewitness must vote out the killer they saw strike');
});

test('Duck NEVER face-kills with a witness in vision (420px lights-on OR 120px lights-out), unless winning endgame', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_dk', { name: '谨慎坏鸭' });
  engine.startMatch(1000);
  const duck = engine.players[0];
  const prey = engine.players[1];
  const witness = engine.players[2];
  duck.role = 'duck';
  prey.role = 'goose';
  witness.role = 'goose';
  engine.players.slice(3).forEach((p) => {
    p.role = 'goose';
    p.x = 200;
    p.y = 1250;
  });

  // Case A: Lights ON, witness 420px away in open Dining Hall (x=1000..1420, y=710, clearly within 470px Goose vision!)
  duck.x = 1380;
  duck.y = 710;
  prey.x = 1420;
  prey.y = 710;
  witness.x = 1000;
  witness.y = 710;
  const now = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(isSafeDuckKill(duck, prey, engine, now), false, 'Must NOT consider 420px witness safe!');
  const radarA = buildSpatialRadar(duck, engine, now);
  assert.equal(radarA.isolatedPrey, null);
  const optsA = buildTacticalOptions(duck, engine, radarA, now);
  assert.notEqual(
    optsA[0].action,
    'strike',
    'Default priority option #1 must NOT be a face-kill while a witness can see'
  );
  const riskyDuckStrike = optsA.find((o) => o.action === 'strike');
  assert.ok(
    riskyDuckStrike && riskyDuckStrike.desc.includes('高风险'),
    'LLM still sees risk-annotated strike option to judge autonomously by personality'
  );

  // Hold the sightline fixed while the duck makes its normal decisions for 1.5 seconds.
  // A full simulation lets the witness walk away, making a later unwitnessed kill legitimate.
  let t = now;
  for (let i = 0; i < 45; i++) {
    t += 33;
    stepAIRoam(duck, engine, 0, t);
  }
  assert.equal(prey.alive, true, 'Duck AI must refuse to face-kill in front of a visible witness');

  // Case B: Lights OUT, witness close at 120px (within 175px lights-out vision!) -> STILL unsafe!
  engine.lightsOut = true;
  duck.x = 1140;
  duck.y = 710;
  prey.x = 1180;
  prey.y = 710;
  witness.x = 1060;
  witness.y = 710;
  assert.equal(isSafeDuckKill(duck, prey, engine, t + 100), false, 'Even during Lights Out, 120px witness is unsafe!');

  // Case C: Endgame 1 Duck vs 2 regular Geese -> 1 kill wins the game immediately, so strike IS allowed!
  engine.players.slice(3).forEach((p) => (p.alive = false));
  assert.equal(isSafeDuckKill(duck, prey, engine, t + 200), true, 'Endgame winning kill overrides witness check');
});

test('Sheriff AI never misfires on innocent Goose standing near a corpse; 6p caps at 1 Duck so 1 kill never insta-wins', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_host', { name: '房主测试' });
  engine.updateLobbySettings({ totalPlayers: 6, duckCount: 2 }, 'sid_host');
  engine.startMatch('sid_host', 1000);

  // 6-player match caps Ducks at 1 (2 Ducks requires 7+ players)
  const ducks = engine.players.filter((p) => isDuckRole(p.role));
  assert.equal(ducks.length, 1, '6-player match must cap Ducks at 1 for balance');

  // Verify 7-player match allows 2 Ducks
  const engine7 = new ManorGameEngine();
  engine7.registerHuman('sid_h7', { name: '七人房主' });
  engine7.updateLobbySettings({ totalPlayers: 7, duckCount: 2 }, 'sid_h7');
  engine7.startMatch('sid_h7', 1000);
  assert.equal(engine7.players.filter((p) => isDuckRole(p.role)).length, 2);

  // Place a corpse next to an innocent Goose and let Sheriff walk up and see them!
  const duck = engine.players.find((p) => isDuckRole(p.role));
  const sheriff = engine.players.find((p) => p.role === 'sheriff');
  const innocent = engine.players.find((p) => p.role === 'goose' || p.role === 'detective' || p.role === 'canadian');
  const victim = engine.players.find((p) => p.id !== duck.id && p.id !== sheriff.id && p.id !== innocent.id);
  victim.alive = false;
  engine.bodies.push({
    id: 'b_test',
    victimId: victim.id,
    victimName: victim.name,
    color: victim.color,
    x: 1040,
    y: 340,
    roomName: '古典图书馆'
  });
  innocent.x = 1080;
  innocent.y = 340;
  sheriff.x = 1120;
  sheriff.y = 340;

  const afterLock = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  updateWitnessLog(sheriff, engine, afterLock);
  const aliveNames = engine.players.filter((p) => p.alive && p.id !== sheriff.id).map((p) => p.name);
  assert.equal(
    sheriff.getTopHardSuspect(aliveNames, 95),
    null,
    'Standing near a body must NOT grant 95+ kill proof for Sheriff AI'
  );
  const radar = buildSpatialRadar(sheriff, engine, afterLock);
  const opts = buildTacticalOptions(sheriff, engine, radar, afterLock);
  assert.notEqual(
    opts[0].action,
    'strike',
    'Built-in default priority #1 must NOT auto-misfire on an innocent Goose merely standing near a body'
  );
  const sheriffGamble = opts.find((o) => o.action === 'strike');
  assert.ok(
    sheriffGamble && sheriffGamble.desc.includes('未握100%铁证'),
    'LLM Sheriff still retains freedom to gamble a strike with honest double-kill risk warning'
  );
  assert.equal(engine.checkWinConditions(afterLock), false, 'After 1 kill in 6p game, match MUST continue');
});

test('Multi-round memory survives tie votes and flags murdered accuser (silencing) in Round 2', async () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_m1', { name: '大鹅侦探' });
  engine.startMatch(1000);

  const duck = engine.players[0]; // 大鹅侦探
  const gemini = engine.players[1];
  const bystander = engine.players[2];
  duck.role = 'duck';
  gemini.role = 'goose';
  bystander.role = 'goose';
  engine.players.slice(3).forEach((p) => (p.role = 'goose'));

  // Round 1: Gemini witnesses Duck venting and calls Duck out, but Round 1 ends in a TIE!
  gemini.x = VENTS[0].x + 50;
  gemini.y = VENTS[0].y;
  duck.x = VENTS[0].x;
  duck.y = VENTS[0].y;
  assert.equal(engine.useVent(duck, VENTS[0], 5000), true);

  engine.startMeeting(gemini, 'bell', '', '红毯宴会厅', 10000);
  engine.phase = 'discuss';
  engine.meeting.transcript.push({
    speakerId: gemini.id,
    speakerName: gemini.name,
    text: `铁狼就是${duck.name}！我亲眼看见${duck.name}在古典图书馆钻了地下密道！`
  });
  engine.phase = 'vote';
  engine.castVote(gemini.id, duck.id, 11000);
  engine.castVote(duck.id, gemini.id, 11100);
  engine.tallyVotesAndEject(12000); // Tie -> no ejection!

  // Round 1 history & unresolved hard accusation MUST persist across the tie!
  assert.equal(engine.meetingHistory.length, 1, 'Tie round MUST still be saved into meetingHistory');
  assert.ok(
    bystander.ai.roundMemory.some((m) => m.includes(gemini.name) && m.includes(duck.name)),
    'Bystander must remember Gemini accusing Duck in Round 1 even after a tie'
  );
  assert.ok((bystander.suspectScores.get(duck.name) || 0) >= 30, 'Bystander keeps elevated suspicion on accused Duck');

  // Round 2: Duck murders Gemini to silence him -> Bystander reports Gemini's body!
  engine.phase = 'roam';
  gemini.alive = false;
  engine.bodies.push({
    id: 'b_gem',
    victimId: gemini.id,
    victimName: gemini.name,
    color: gemini.color,
    x: 1000,
    y: 220,
    roomName: '红毯宴会厅'
  });
  engine.reportBody(bystander, engine.bodies[0], 30000);
  engine.phase = 'discuss';

  const aliveOthers = engine.players.filter((p) => p.alive && p.id !== bystander.id).map((p) => p.name);
  const { summaryText, silencedAlerts } = buildPriorRoundsSummary(bystander, engine, aliveOthers);
  assert.ok(summaryText.includes('第1轮') && summaryText.includes(duck.name), 'Round 2 context includes Round 1 summary');
  assert.equal(silencedAlerts.length, 1, 'Must trigger silenced-accuser alert when Round 1 accuser gets killed');
  assert.equal(silencedAlerts[0].target, duck.name);

  // Bystander immediately calls out & votes out Duck for silencing Gemini!
  const speech = engine.meetingBrain.runLocalDebate(bystander, engine, aliveOthers);
  assert.ok(speech.speech.includes(duck.name) && speech.speech.includes('灭口'));
  const votes = await engine.meetingBrain.decideAllVotesParallel([bystander], engine);
  assert.equal(votes[0].targetName, duck.name);
});

test('In-game players use numeric seat names (1号..N号) and voting tally shows clean name + vote count', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_n1', { name: '大厅自定义名' });
  engine.startMatch(1000);

  assert.deepEqual(
    engine.players.map((p) => p.name),
    ['1号', '2号', '3号', '4号', '5号', '6号'],
    'All in-match fighters must use clean numeric seat labels 1号..N号'
  );
  // Reconnecting mid-match must preserve numeric seat name while keeping coachName
  engine.registerHuman('sid_n1', { name: '重连改名' });
  assert.equal(engine.players[0].name, '1号');
  assert.equal(engine.players[0].coachName, '重连改名');

  // Verify voteTotals aggregates clean targetName + count sorted descending
  engine.startMeeting(engine.players[0], 'bell', '', '红毯宴会厅', 20000);
  engine.phase = 'vote';
  engine.castVote(engine.players[0].id, engine.players[2].id, 21000); // -> 3号
  engine.castVote(engine.players[1].id, engine.players[2].id, 21100); // -> 3号
  engine.castVote(engine.players[2].id, engine.players[3].id, 21200); // -> 4号
  engine.castVote(engine.players[3].id, 'skip', 21300); // -> 弃票
  engine.tallyVotesAndEject(22000);

  const totals = engine.ejectResult.voteTotals;
  assert.equal(totals[0].targetName, '3号');
  assert.equal(totals[0].count, 2);
  assert.ok(totals.some((t) => t.targetName === '4号' && t.count === 1));
  assert.ok(totals.some((t) => t.targetName === '弃票' && t.count === 1));
});

test('Pre-speech thought CoT hides private thought during streaming and Round-Table speech has zero ambiguous "你"', () => {
  // New CoT order: 心声 first, 发言 second -> streaming must hide 心声 completely until 发言 appears!
  assert.equal(extractLiveSpeechPreview('心声：先梳理一下3号的路线矛盾'), '');
  assert.equal(
    extractLiveSpeechPreview('心声：先梳理3号矛盾\n发言：我刚从图书馆过来，3号说在后花园对不上！'),
    '我刚从图书馆过来，3号说在后花园对不上！'
  );

  // Built-in lie-catching & rebuttal speeches must use exact seat numbers and ZERO ambiguous "你"!
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_p', { name: '测试' });
  engine.startMatch(1000);
  const goose = engine.players[0]; // 1号
  const liar = engine.players[1]; // 2号
  goose.role = 'goose';
  liar.role = 'duck';
  const now = Date.now();
  goose.ai.sightings = [{ name: liar.name, room: '庄园厨房', at: now - 8000 }];

  engine.startMeeting(goose, 'bell', '', '红毯宴会厅', now);
  engine.phase = 'discuss';
  engine.meeting.transcript.push({
    speakerId: liar.id,
    speakerName: liar.name,
    text: '我一直在古典图书馆做任务，1号很可疑！'
  });

  const aliveOthers = engine.players.filter((p) => p.alive && p.id !== goose.id).map((p) => p.name);
  const res = engine.meetingBrain.runLocalDebate(goose, engine, aliveOthers);
  assert.equal(res.speech.includes('你'), false, `Round-Table speech must NOT contain ambiguous "你": ${res.speech}`);
  assert.ok(res.speech.includes('2号'), 'Speech must clearly name 2号 by seat number');
});

test('Host shared API test toggle powers all 6 seats safely without leaking key, and roam chats stay complete & paired', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_host', {
    name: '房主',
    llmConfig: { enabled: true, baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-chat', apiKey: 'secret-host-key' }
  });
  engine.startMatch('sid_host', 1000);

  // Default test mode (shareHostLlmForBots=true): ALL 6 seats resolve to host's API while key NEVER leaks in snapshot!
  assert.equal(engine.shareHostLlmForBots, true);
  for (const p of engine.players) {
    assert.equal(engine.getPlayerLlmConfig(p)?.model, 'deepseek-chat');
  }
  const snap = engine.getSnapshotFor('sid_host', 1200);
  assert.equal(JSON.stringify(snap).includes('secret-host-key'), false);

  // When host turns OFF shareHostLlmForBots (for public sharing), bot seats revert to built-in local AI!
  engine.shareHostLlmForBots = false;
  assert.equal(engine.getPlayerLlmConfig(engine.players[0])?.model, 'deepseek-chat');
  assert.equal(engine.getPlayerLlmConfig(engine.players[1]), null);

  // Roam sentence cleaner cuts cleanly at punctuation, never mid-word!
  const cleaned = cleanCompleteRoamLine('3号刚从图书馆过来，要不要一起去厨房做任务？反正这边挺黑的，咱俩贴着走更安全一点。', 32);
  assert.ok(cleaned.endsWith('？') || cleaned.endsWith('。'), `Must end cleanly at punctuation: ${cleaned}`);
});

test('Kill sound notifies only nearby AIs (<= 560px) to investigate & find the corpse, while distant AIs hear nothing', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_snd', { name: '听声鹅' });
  engine.startMatch(1000);
  const duck = engine.players[0];
  const victim = engine.players[1];
  const nearListener = engine.players[2];
  const farListener = engine.players[3];
  duck.role = 'duck';
  victim.role = 'goose';
  nearListener.role = 'goose';
  farListener.role = 'goose';
  engine.players.slice(4).forEach((p) => {
    p.role = 'goose';
    p.x = 1750;
    p.y = 1280;
  });

  // Kill on the open Observatory floor, within earshot across the Library wall.
  duck.x = 462;
  duck.y = 180;
  victim.x = 490;
  victim.y = 180;
  nearListener.x = 720;
  nearListener.y = 180;
  farListener.x = 2400;
  farListener.y = 1700;

  const killAt = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(duck, victim, killAt), true);

  // Near listener behind wall heard the sound & gets heardSound investigation target; far listener heard NOTHING!
  assert.ok(nearListener.ai.heardSound, 'Nearby AI within 560px must hear kill sound');
  assert.equal(nearListener.ai.heardSound.roomName, '星空观象台');
  assert.ok(nearListener.clues.some((c) => c.text.includes('惨叫声')));
  assert.equal(farListener.ai.heardSound, null, 'Distant AI across manor must NOT hear kill sound');
  assert.equal(farListener.clues.some((c) => c.text.includes('惨叫声')), false);

  // Near listener actively heads toward the sound to locate the body!
  const startDist = Math.hypot(nearListener.x - victim.x, nearListener.y - victim.y);
  let t = killAt;
  for (let i = 0; i < 45; i++) {
    t += 33;
    engine.step(0.033, t);
    if (engine.phase === 'alert') break;
  }
  const endDist = Math.hypot(nearListener.x - victim.x, nearListener.y - victim.y);
  assert.ok(engine.phase === 'alert' || endDist < startDist || nearListener.statusText.includes('惨叫') || nearListener.statusText.includes('排查'));
});

test('Official GGD win-condition matrix: dead Geese NEVER win by tasks, 0 living Geese = Duck win, fixed task pool', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_win', { name: '胜负测试' });
  engine.startMatch(1000);
  const [duck, dodo, g1, g2, g3, g4] = engine.players;
  duck.role = 'duck';
  dodo.role = 'dodo';
  g1.role = 'goose';
  g2.role = 'goose';
  g3.role = 'goose';
  g4.role = 'canadian';

  // Fixed total tasks across 4 Good Geese (6 spread-out tasks each = 24); killing a Goose must NOT shrink total or inflate ratio!
  g1.completedTasks.add(g1.tasks[0]);
  const ratioBefore = engine.getTaskProgressRatio();
  assert.equal(engine.getTaskCounts().total, 24);
  g1.alive = false;
  assert.equal(engine.getTaskCounts().total, 24, 'Dead Goose must NOT shrink total task pool');
  assert.equal(engine.getTaskProgressRatio(), ratioBefore, 'Killing a Goose must NEVER inflate task ratio');

  // 1 Duck + 1 Good Goose + 1 Dodo -> game continues!
  g2.alive = false;
  g3.alive = false;
  assert.equal(engine.checkWinConditions(2000), false, '1 Duck vs 1 Goose + 1 Dodo must continue');

  // Kill the LAST Good Goose -> 0 Good Geese left (only 1 Duck + 1 Dodo) -> DUCK MUST WIN (NEVER Goose task win!)
  g4.alive = false;
  assert.equal(engine.checkWinConditions(3000), true);
  assert.equal(engine.summary.winner, 'duck', 'When all Good Geese are dead, Ducks MUST win!');

  // Separate check: if all living+ghost Geese finish 100% tasks while at least 1 Goose is alive & lights ON -> Goose win!
  const engine2 = new ManorGameEngine();
  engine2.registerHuman('sid_win2', { name: '任务测试' });
  engine2.startMatch(1000);
  engine2.players[0].role = 'duck';
  engine2.players.slice(1).forEach((p) => {
    p.role = 'goose';
    p.tasks.forEach((tid) => p.completedTasks.add(tid));
  });
  engine2.lightsOut = true;
  assert.equal(engine2.checkWinConditions(2000), false, 'Lights Out blocks task win until repaired');
  engine2.lightsOut = false;
  assert.equal(engine2.checkWinConditions(3000), true);
  assert.equal(engine2.summary.winner, 'goose');
});

test('Bottom-left roam chat only shows self-related lines; crowd stack-kill narrows suspects strictly to stacked players', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_me', { name: '我方教练' });
  engine.startMatch(1000);
  const [me, duck, stackedGoose, viewerGoose, absentGoose, victim] = engine.players;
  me.role = 'goose';
  duck.role = 'duck';
  stackedGoose.role = 'goose';
  viewerGoose.role = 'goose';
  absentGoose.role = 'goose';
  victim.role = 'goose';

  // Two bystanders chat right next to `me` -> `me` snapshot roamChats MUST stay empty (only self-related!)
  me.x = 1000;
  me.y = 220;
  stackedGoose.x = 1060;
  stackedGoose.y = 220;
  viewerGoose.x = 1100;
  viewerGoose.y = 220;
  engine.postRoamChat(stackedGoose, viewerGoose, '4号一起走吗？', 'team', 5000);
  assert.equal(engine.getSnapshotFor(me.id, 5100).roamChats.length, 0, 'Unrelated bystander chats must NOT clutter bottom-left');
  engine.postRoamChat(stackedGoose, me, '1号顺路去厨房吗？', 'team', 5200);
  assert.equal(engine.getSnapshotFor(me.id, 5300).roamChats.length, 1, 'Chat directly addressed to me MUST appear');

  // Crowd stack-kill: Duck & stackedGoose are both within 100px of victim; viewerGoose watches from 220px away
  victim.x = 1280;
  victim.y = 1110;
  duck.x = 1240;
  duck.y = 1110;
  stackedGoose.x = 1330;
  stackedGoose.y = 1110;
  viewerGoose.x = 1060;
  viewerGoose.y = 1110;
  absentGoose.x = 200;
  absentGoose.y = 140;

  const killAt = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(duck, victim, killAt), true);

  // stackedGoose was in the stack with only Duck -> stackedGoose excludes self and 100% nails Duck!
  assert.equal(stackedGoose.getTopHardSuspect(), duck.name, 'Survivor inside 2-person stack knows the other stacked person is 100% Duck');
  // viewerGoose watched from 220px away -> records stack-kill clue naming ONLY [duck, stackedGoose], NOT absentGoose!
  const vClue = viewerGoose.hardClues.find((c) => c.text.includes('人群混刀'));
  assert.ok(vClue, 'Viewer watching crowd kill must record 人群混刀 clue');
  assert.ok(vClue.text.includes(duck.name) && vClue.text.includes(stackedGoose.name));
  assert.equal(vClue.text.includes(absentGoose.name), false, 'Absent player must NOT be accused in stack kill');
});

test('Room anchors are obstacle-free, Lights Out enforces mutual vision for roam chat, and chat aligns AI action', () => {
  // 1. Every room anchor must be 100% obstacle-free (no wall/table push!)
  for (const [roomName, pt] of Object.entries(ROOM_ANCHORS)) {
    const res = resolveWallCollision(pt.x, pt.y, PLAYER_RADIUS);
    assert.ok(
      Math.hypot(res.x - pt.x, res.y - pt.y) < 1,
      `Room anchor for ${roomName} must not collide with any obstacle`
    );
  }

  // 2. Lights Out mutual-vision roam chat gate: Duck at 220px sees Goose, but blind Goose (175px vision) cannot see Duck -> NO chat!
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_v', { name: '视野测试' });
  engine.startMatch(1000);
  const [duck, goose] = engine.players;
  duck.role = 'duck';
  goose.role = 'goose';
  duck.x = 1020;
  duck.y = 710;
  goose.x = 1240; // 220px away in open Dining Hall: inside Duck vision (560px), outside Goose dark vision (175px)!
  goose.y = 710;
  engine.lightsOut = true;
  assert.equal(canChatMutually(duck, goose, engine, []), false, 'Duck cannot chat with a blind Goose outside 175px during Lights Out');
  goose.x = 1140; // 120px away: mutually visible even during Lights Out!
  assert.equal(canChatMutually(duck, goose, engine, []), true, 'Mutually visible players within 175px CAN chat during Lights Out');

  // 3. Chat-to-action alignment: agreeing to go to Kitchen immediately sets goto('庄园厨房')!
  engine.lightsOut = false;
  syncActionWithChat(goose, duck, '行啊1号，咱俩一起去庄园厨房做任务吧。', { intent: 'team' }, engine, 6000);
  assert.equal(goose.ai.tactical.action, 'goto');
  assert.equal(goose.ai.tactical.roomName, '庄园厨房');
});

test('Room short-name aliases prevent false lie flags, and Round-2 roam cleanly resets Round-1 sightings/clues', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_alias', { name: '核查鹅' });
  engine.startMatch(1000);
  const [checker, speaker, survivingDuck] = engine.players;
  checker.role = 'goose';
  speaker.role = 'goose';
  survivingDuck.role = 'duck';
  engine.players.slice(3).forEach((p) => (p.role = 'goose'));
  checker.ai.sightings = [{ name: speaker.name, room: '红毯宴会厅', at: 4000 }];
  engine.meeting = {
    round: 1,
    transcript: [{ speakerName: speaker.name, text: '我这轮走过宴会厅、厨房和地窖，全程正常做任务。' }]
  };
  assert.equal(
    detectTranscriptContradictions(checker, engine, 8000).length,
    0,
    'Short room name "宴会厅" must match "红毯宴会厅" without false-positive lie accusation'
  );

  // Genuine lie (claimed only Garden while seen in Dining Hall) MUST still be caught!
  engine.meeting.transcript = [{ speakerName: speaker.name, text: '我这轮一直在花园，根本没去过别的房间。' }];
  assert.equal(detectTranscriptContradictions(checker, engine, 8000).length, 1);

  // Simulate Round-1 ejection of `speaker` -> Round-2 roam_resumed clears old sightings/clues & prunes dead hardClues!
  checker.addClue(`看到 ${speaker.name} 在做任务`, speaker.name, -4, 4000);
  checker.addClue(`亲眼看见 ${speaker.name} 钻密道`, speaker.name, 105, 4000, true);
  checker.killedThisRound = true;
  checker.inspectedThisRound = true;
  speaker.alive = false;
  engine.phase = 'eject';
  engine.ejectResult = { ejected: true, victimId: speaker.id, victimName: speaker.name };
  engine.phaseEndsAt = 9000;
  engine.step(0.033, 9100);

  assert.equal(engine.phase, 'roam');
  assert.equal(checker.clues.length, 0, 'Round-1 casual clues must reset on Round 2');
  assert.equal(checker.ai.sightings.length, 0, 'Round-1 sightings must reset on Round 2');
  assert.equal(
    checker.hardClues.some((c) => c.target === speaker.name),
    false,
    'Hard clues targeting ejected Round-1 players must be pruned'
  );
  assert.equal(checker.killedThisRound, false);
  assert.equal(checker.inspectedThisRound, false);
});

test('Morphling samples non-Duck, disguises for 14s, and frames the mimicked innocent in front of eyewitnesses', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_m', { name: '变形鸭测试' });
  engine.startMatch(1000);
  const [morphling, framedGoose, victim, witness] = engine.players;
  morphling.role = 'morphling';
  framedGoose.role = 'goose';
  victim.role = 'goose';
  witness.role = 'goose';
  engine.players.slice(4).forEach((p) => {
    p.role = 'goose';
    p.x = 1750;
    p.y = 1280;
  });

  // Sample framedGoose -> move away out of sight -> activate morph -> kill victim in front of witness (open Dining Hall y=710)!
  morphling.x = 1220;
  morphling.y = 710;
  framedGoose.x = 1260;
  framedGoose.y = 710;
  witness.x = 2400;
  witness.y = 1700;
  victim.x = 2400;
  victim.y = 1700;
  const tSample = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.sampleForMorph(morphling, framedGoose, tSample), true);
  // Move framedGoose far away BEFORE morphing so nobody sees the live transformation!
  framedGoose.x = 200;
  framedGoose.y = 1400;
  assert.equal(engine.activateMorph(morphling, tSample + 500), true);

  victim.x = 1260;
  victim.y = 710;
  witness.x = 1060;
  witness.y = 710;

  // Non-duck snapshot sees Morphling disguised as framedGoose!
  // Rule change (contract item 5): the disguised body is listed under a stable alias id, never the real seat id.
  const witSnap = engine.getSnapshotFor(witness.id, tSample + 600);
  const seenMorphling = witSnap.players.find((p) => p.id === morphling.aliasId);
  assert.equal(seenMorphling.name, framedGoose.name, 'Witness snapshot must show Morphling disguised as framedGoose');
  assert.equal(seenMorphling.color, framedGoose.color);
  assert.equal(seenMorphling.morphedAs, '', 'Witness must NOT see secret morphedAs tag');
  const realSeat = witSnap.players.find((p) => p.id === morphling.id);
  assert.equal(realSeat.visible, false, 'Real seat id stays listed only as an unseen placeholder while disguised');
  assert.equal(realSeat.x, -9999);

  const selfSnap = engine.getSnapshotFor(morphling.id, tSample + 600);
  assert.equal(selfSnap.me.morphedAs, framedGoose.name);

  // Kill victim right in front of witness -> witness records framedGoose as the killer!
  assert.equal(engine.tryKill(morphling, victim, tSample + 700), true);
  assert.equal(
    witness.getTopHardSuspect(),
    framedGoose.name,
    'Eyewitness must genuinely blame the mimicked innocent, NOT Morphling real seat!'
  );
  assert.equal(morphling.ai.exposedTo.includes(witness.name), false, 'Morphling real identity stays unexposed');
});

test('Demolitionist plants 12s timed bomb, victim hot-potato passes it, and explosion kills final holder', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_b', { name: '炸弹测试' });
  engine.startMatch(1000);
  const [demo, firstVictim, secondVictim] = engine.players;
  demo.role = 'demolitionist';
  firstVictim.role = 'goose';
  secondVictim.role = 'goose';
  engine.players.slice(3).forEach((p) => {
    p.role = 'goose';
    p.x = 1750;
    p.y = 1280;
  });

  demo.x = 910;
  demo.y = 220;
  firstVictim.x = 950;
  firstVictim.y = 220;
  secondVictim.x = 1020;
  secondVictim.y = 220;

  const tPlant = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(demo, firstVictim, tPlant), true);
  assert.equal(firstVictim.alive, true, 'Demolitionist plants timed bomb instead of instant slash');
  assert.ok(firstVictim.bomb, 'Target carries armed timed bomb');

  // Cannot pass before 1.8s arming delay
  assert.equal(engine.tryPassBomb(firstVictim, secondVictim, tPlant + 500), false);
  // After 2.3s (past arming & pass cooldown), hot-potato pass transfers bomb to secondVictim!
  assert.equal(engine.tryPassBomb(firstVictim, secondVictim, tPlant + 2400), true);
  assert.equal(firstVictim.bomb, null);
  assert.ok(secondVictim.bomb);

  // Fuse expires -> secondVictim explodes into drumstick corpse & demo gets kill credit!
  engine.stepBombs(tPlant + BOMB_FUSE_SEC * 1000 + 100);
  assert.equal(secondVictim.alive, false);
  assert.equal(firstVictim.alive, true);
  assert.equal(demo.kills, 1);
  assert.equal(demo.killedThisRound, true);
  assert.equal(engine.bodies.length, 1);
  assert.equal(engine.bodies[0].victimId, secondVictim.id);
});

test('Detective inspects once per round: detects killer bloodstain (+100 hard clue) vs innocent (-30)', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_det', { name: '侦探测试' });
  engine.startMatch(1000);
  const [det, duck, innocent] = engine.players;
  det.role = 'detective';
  duck.role = 'duck';
  innocent.role = 'goose';
  engine.players.slice(3).forEach((p) => (p.role = 'goose'));

  det.x = 1000;
  det.y = 220;
  innocent.x = 1050;
  innocent.y = 220;
  duck.x = 1060;
  duck.y = 220;

  const tCheck = 1000 + 20000;
  const resClean = engine.inspectPlayer(det, innocent, tCheck);
  assert.equal(resClean.ok, true);
  assert.equal(resClean.hasBlood, false);
  assert.equal(det.canInspect?.(det, tCheck + 5000) ?? engine.canInspect(det, tCheck + 5000), false, 'Max 1 inspection per round');

  // Fresh round: killer has killedThisRound = true -> Detective catches bloodstain!
  det.inspectedThisRound = false;
  det.lastInspectAt = 0;
  duck.killedThisRound = true;
  const resBlood = engine.inspectPlayer(det, duck, tCheck + 1000);
  assert.equal(resBlood.ok, true);
  assert.equal(resBlood.hasBlood, true);
  assert.equal(det.getTopHardSuspect(), duck.name, 'Bloodstain inspection creates +100 hard clue');
});

test('Pelican swallows players whole: killing Pelican frees belly, meeting digests belly, eating all wins solo', () => {
  // Case A: Swallow -> kill Pelican -> swallowed player pops out ALIVE!
  const engineA = new ManorGameEngine();
  engineA.registerHuman('sid_p1', { name: '鹈鹕测试A' });
  engineA.startMatch(1000);
  const [peli, victim, sheriff] = engineA.players;
  peli.role = 'pelican';
  victim.role = 'goose';
  sheriff.role = 'sheriff';
  engineA.players[3].role = 'duck';
  engineA.players.slice(4).forEach((p) => (p.role = 'goose'));

  peli.x = 1000;
  peli.y = 220;
  victim.x = 1040;
  victim.y = 220;
  sheriff.x = 1030;
  sheriff.y = 220;

  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engineA.pelicanSwallow(peli, victim, tEat), true);
  assert.equal(victim.alive, true, 'Swallowed victim stays alive inside belly before meeting');
  assert.equal(victim.swallowedBy, peli.id);
  assert.equal(engineA.bodies.length, 0, 'Pelican swallow leaves NO corpse');

  assert.equal(engineA.tryKill(sheriff, peli, tEat + 500), true);
  assert.equal(peli.alive, false);
  assert.equal(victim.alive, true);
  assert.equal(victim.swallowedBy, null, 'Killing Pelican immediately releases everyone alive from its belly!');

  // Case B: Meeting starts while victim is inside belly -> victim is digested!
  const engineB = new ManorGameEngine();
  engineB.registerHuman('sid_p2', { name: '鹈鹕测试B' });
  engineB.startMatch(1000);
  const [peliB, victimB, reporterB] = engineB.players;
  peliB.role = 'pelican';
  victimB.role = 'goose';
  reporterB.role = 'goose';
  engineB.players[3].role = 'duck';
  peliB.x = 1000;
  peliB.y = 220;
  victimB.x = 1030;
  victimB.y = 220;
  assert.equal(engineB.pelicanSwallow(peliB, victimB, tEat), true);
  engineB.startMeeting(reporterB, 'bell', '', '红毯宴会厅', tEat + 500);
  assert.equal(victimB.alive, false, 'Meeting digests players still inside Pelican belly');
  assert.ok(victimB.deathReason.includes('鹈鹕'));

  // Case C: Pelican swallows the last free player -> Pelican immediately wins solo!
  const engineC = new ManorGameEngine();
  engineC.registerHuman('sid_p3', { name: '鹈鹕独赢' });
  engineC.startMatch(1000);
  const [peliC, lastPrey] = engineC.players;
  peliC.role = 'pelican';
  lastPrey.role = 'duck';
  engineC.players.slice(2).forEach((p) => (p.alive = false));
  peliC.x = 1000;
  peliC.y = 220;
  lastPrey.x = 1030;
  lastPrey.y = 220;
  assert.equal(engineC.pelicanSwallow(peliC, lastPrey, tEat), true);
  assert.equal(engineC.phase, 'ended');
  assert.equal(engineC.summary.winner, 'pelican', 'Pelican eating the last free player triggers Pelican solo win!');
});

test('Playtest regressions: Duck never face-vents or rats out Duck mate; no hallucinated silenced accuser; bomb flee & Detective lock', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_reg', { name: '回归测试' });
  engine.startMatch(1000);
  const [duck1, duck2, goose, det, p5, p6] = engine.players;
  duck1.role = 'morphling';
  duck2.role = 'demolitionist';
  goose.role = 'goose';
  det.role = 'detective';
  p5.role = 'goose';
  p6.role = 'pelican';

  // 1. Duck standing on Cellar vent with Goose witness right there -> isSafeDuckVent is FALSE & tactical menu omits vent!
  const cellarVent = VENTS.find((v) => v.roomName === '幽暗地窖');
  duck1.x = cellarVent.x;
  duck1.y = cellarVent.y;
  goose.x = cellarVent.x + 110;
  goose.y = cellarVent.y;
  duck2.x = cellarVent.x + 70;
  duck2.y = cellarVent.y;
  det.x = 1750;
  det.y = 1280;
  p5.x = 200;
  p5.y = 140;
  p6.x = 220;
  p6.y = 140;

  const nowEarly = 1000 + 8000;
  assert.equal(isSafeDuckVent(duck1, cellarVent, engine, nowEarly), false, 'Vent with Goose watching must be unsafe');
  const radar = buildSpatialRadar(duck1, engine, nowEarly);
  assert.equal(radar.ventSafe, false);
  const opts = buildTacticalOptions(duck1, engine, radar, nowEarly);
  assert.equal(opts.some((o) => o.action === 'vent'), false, 'Tactical menu must NEVER offer suicidal face-vent');

  // 2. Duck mate seeing Duck1 vent must NOT record enemy hard clue against its own teammate!
  duck1.lastVentedAt = nowEarly - 500;
  updateWitnessLog(duck2, engine, nowEarly);
  assert.equal(duck2.hardClues.some((c) => c.target === duck1.name), false, 'Duck mate must NOT record vent clue against teammate');

  // 3. Detective cannot waste inspection during opening 16s kill lock!
  assert.equal(engine.canInspect(det, 1000 + 12000), false, 'Detective must wait until opening kill lock ends');
  assert.equal(engine.canInspect(det, 1000 + (OPENING_KILL_LOCK_SEC + 1) * 1000), true);

  // 4. Morphling auto-clears dead sample and refuses to morph into a dead player!
  assert.equal(engine.sampleForMorph(duck1, goose, nowEarly), true);
  goose.alive = false;
  assert.equal(engine.canMorph(duck1, nowEarly + 100), false, 'Morphling must never morph into a dead player');
  assert.equal(duck1.morphSample, null);

  // 5. Passing a bomb triggers fleeBombUntil so passer sprints away instead of ping-ponging!
  goose.alive = true;
  const tBomb = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  duck2.x = 910;
  duck2.y = 220;
  goose.x = 950;
  goose.y = 220;
  p5.x = 1010;
  p5.y = 220;
  assert.equal(engine.tryKill(duck2, goose, tBomb), true);
  assert.ok(duck2.ai.fleeBombUntil > tBomb, 'Demolitionist immediately flees after planting bomb');
  assert.equal(engine.tryPassBomb(goose, p5, tBomb + 2400), true);
  assert.ok(goose.ai.fleeBombUntil > tBomb + 2400, 'Bomb passer immediately flees away from new holder');

  // 6. Exact Round-1 transcript from live playtest: "8号说的我作证...跟8号投1号" must NEVER accuse 8号!
  engine.meeting = {
    round: 1,
    reason: 'bell',
    reporterName: p6.name,
    location: '红毯宴会厅',
    transcript: [
      {
        speakerName: duck2.name,
        text: `${p6.name}说的我作证，我在地窖也亲眼看见${duck1.name}钻地下密道，这轮我跟${p6.name}投${duck1.name}。`
      }
    ],
    votes: new Map([[duck2.id, duck1.id]])
  };
  recordRoundMemory(engine, {
    ejected: true,
    victimId: duck1.id,
    victimName: duck1.name,
    roleId: 'morphling',
    roleName: '变形鸭',
    voteTotals: [{ targetName: duck1.name, count: 5 }]
  });
  const r1Accs = engine.meetingHistory[0].hardAccusations;
  assert.equal(
    r1Accs.some((a) => a.accuser === duck2.name && a.target === p6.name),
    false,
    'Agreeing with 6号 to vote 1号 must NEVER be logged as accusing 6号!'
  );
  // In Round 2, even if duck2 dies, p6 must NEVER get a hallucinated silenced-accuser alert!
  engine.meeting = { round: 2, reason: 'body', victimName: duck2.name, location: '古典图书馆', transcript: [] };
  const aliveR2 = [det.name, p5.name, p6.name];
  const { silencedAlerts } = buildPriorRoundsSummary(det, engine, aliveR2);
  assert.equal(silencedAlerts.length, 0, 'Must produce ZERO hallucinated silenced-accuser alerts');
});

test('Strict hidden-info rules: bombs only visible to carrier (after pass/arm), ejection hides role until match end, zero transcript/belly leaks', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_h', { name: '隐秘测试' });
  engine.startMatch(1000);
  const [demo, victimA, bystanderB, pelican, prey, g6] = engine.players;
  demo.role = 'demolitionist';
  victimA.role = 'goose';
  bystanderB.role = 'goose';
  pelican.role = 'pelican';
  prey.role = 'goose';
  g6.role = 'goose';

  demo.x = 910;
  demo.y = 220;
  victimA.x = 950;
  victimA.y = 220;
  bystanderB.x = 1020;
  bystanderB.y = 220;
  pelican.x = 200;
  pelican.y = 140;
  prey.x = 230;
  prey.y = 140;
  g6.x = 1750;
  g6.y = 1280;

  const t0 = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.tryKill(demo, victimA, t0), true);

  // Before 1.8s arming delay: NEITHER victimA NOR bystanderB sees the bomb!
  assert.equal(engine.getSnapshotFor(victimA.id, t0 + 500).me.bombLeftSec, 0, 'Carrier must not see bomb before 1.8s arming');
  assert.equal(
    engine.getSnapshotFor(bystanderB.id, t0 + 500).players.find((p) => p.id === victimA.id).bombLeftSec,
    0,
    'Bystander must NEVER see bomb on another player'
  );

  // After 1.8s arming delay: victimA sees own bomb; bystanderB standing 70px away STILL sees 0!
  engine.stepBombs(t0 + 2000);
  assert.ok(engine.getSnapshotFor(victimA.id, t0 + 2000).me.bombLeftSec > 0, 'Carrier sees bomb once armed');
  assert.equal(
    engine.getSnapshotFor(bystanderB.id, t0 + 2000).players.find((p) => p.id === victimA.id).bombLeftSec,
    0,
    'Bystander still MUST NOT see bomb on victimA until passed to them!'
  );
  assert.ok(victimA.clues.some((c) => c.text.includes('定时炸弹')), 'Armed bomb adds honest clue to carrier');

  // Pass bomb to bystanderB -> NOW bystanderB sees own bomb & records who passed it!
  assert.equal(engine.tryPassBomb(victimA, bystanderB, t0 + 2400), true);
  assert.ok(engine.getSnapshotFor(bystanderB.id, t0 + 2450).me.bombLeftSec > 0, 'Recipient sees bomb after receiving pass');
  assert.ok(bystanderB.clues.some((c) => c.text.includes(victimA.name) && c.text.includes('定时炸弹')));

  // Pelican swallows prey -> other living players MUST NOT see swallowedBy in snapshot!
  assert.equal(engine.pelicanSwallow(pelican, prey, t0 + 2500), true);
  assert.equal(
    engine.getSnapshotFor(bystanderB.id, t0 + 2600).players.find((p) => p.id === prey.id).swallowedBy,
    '',
    'Living players must NOT see swallowedBy metadata on other players'
  );
  assert.equal(engine.getSnapshotFor(prey.id, t0 + 2600).me.swallowedBy, pelican.id, 'Swallowed player sees own belly banner');

  // Ejection hides non-Dodo role until match end & transcript masks roleName for living players!
  engine.startMeeting(bystanderB, 'bell', '', '红毯宴会厅', t0 + 3000);
  engine.meeting.transcript.push({
    id: 'sp_1',
    speakerId: demo.id,
    speakerName: demo.name,
    color: demo.color,
    text: '我正常走路线。',
    thought: '藏好炸弹王身份',
    roleName: '炸弹王',
    time: t0 + 3100
  });
  const liveSnap = engine.getSnapshotFor(bystanderB.id, t0 + 3200);
  assert.equal(liveSnap.meeting.transcript[0].roleName, '', 'Meeting transcript must NOT leak roleName to living players');
  assert.equal(liveSnap.meeting.transcript[0].thought, '', 'Meeting transcript must NOT leak private thought to living players');

  engine.phase = 'vote';
  engine.phaseEndsAt = t0 + 30000;
  for (const p of engine.players.filter((pl) => pl.alive)) {
    engine.castVote(p.id, victimA.id, t0 + 3500);
  }
  assert.equal(engine.phase, 'eject');
  assert.equal(engine.ejectResult.ejected, true);
  assert.equal(engine.ejectResult.roleId, 'unknown', 'Ejection MUST hide ejected player role until match end');
  assert.equal(engine.ejectResult.roleName, '');
  assert.ok(engine.ejectResult.subtitle.includes('暂不公布'));
  assert.ok(engine.meetingHistory.at(-1).outcome.includes('身份未公布'));
});

test('13-room Grand Manor has 20 spread tasks, 6 vents, 9 doors, 4 CCTV, 8 ZipZipPipe AI-girl skins, and concise AI speech', () => {
  assert.equal(ROOMS.length, 13, 'Grand Manor must have 13 rooms including Antique Tea Room');
  assert.equal(TASKS.length, 20, 'Grand Manor must have 20 spread-out tasks');
  assert.equal(VENTS.length, 6, 'Grand Manor must have 6 vents across 2 loops');
  assert.equal(DOORS.length, 9, 'Grand Manor must have 9 lockable doors');
  assert.equal(CRISIS_VALVES.length, 2, 'Fire crisis must have 2 dual valves');
  assert.equal(CCTV_CAMERAS.length, 4, 'Grand Manor must have 4 CCTV cameras');
  assert.equal(PLAYER_COLORS.length, 8);
  assert.ok(PLAYER_COLORS.every((c) => c.id && c.name && c.tag), 'All 8 ZipZipPipe AI-girl skins have id, name & tagline');

  const engine = new ManorGameEngine();
  engine.registerHuman('sid_12', { name: '大庄园测试' });
  engine.startMatch(1000);
  const p = engine.players[0];
  assert.equal(p.tasks.length, 6, 'Each player gets 6 tasks');
  const taskRooms = new Set(p.tasks.map((tid) => TASKS.find((t) => t.id === tid)?.roomId));
  assert.equal(taskRooms.size, 6, 'All 6 assigned tasks must be spread across 6 distinct rooms');

  // Verify concise Round-Table speech stays punchy & short!
  engine.startMeeting(p, 'bell', '', '红毯宴会厅', 5000);
  const aliveOthers = engine.players.slice(1).map((pl) => pl.name);
  const res = engine.meetingBrain.runLocalDebate(p, engine, aliveOthers);
  assert.ok(res.speech.length <= 58, `Speech must stay concise (<= 58 chars), got ${res.speech.length}: ${res.speech}`);
});

test('2-player endgame settlement: Pelican vs unarmed Goose wins immediately on digestion, 1v1 combat duel disables bell & skips 16s lock, deadlock guard settles 0-threat', () => {
  // Case 1: Pelican swallows Duck and rings bell leaving ONLY Pelican + 1 unarmed Goose -> instant Pelican win (NO pointless 1v1 tie meeting!)
  const e1 = new ManorGameEngine();
  e1.registerHuman('sid_end1', { name: '残局1' });
  e1.startMatch(1000);
  const [peli, duck, goose] = e1.players;
  peli.role = 'pelican';
  duck.role = 'duck';
  goose.role = 'goose';
  e1.players.slice(3).forEach((p) => (p.alive = false));
  peli.x = 1000;
  peli.y = 220;
  duck.x = 1030;
  duck.y = 220;
  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(e1.pelicanSwallow(peli, duck, tEat), true);
  e1.startMeeting(peli, 'bell', '', '红毯宴会厅', tEat + 500);
  assert.equal(e1.phase, 'ended', 'Pelican digesting Duck to reach 1v1 vs unarmed Goose must settle IMMEDIATELY without tie meeting!');
  assert.equal(e1.summary.winner, 'pelican');

  // Case 2: Pelican vs Sheriff (1v1 combat duel!) -> continues, disables bell, drops lock to 3s, and Sheriff hunts Pelican!
  const e2 = new ManorGameEngine();
  e2.registerHuman('sid_end2', { name: '残局2' });
  e2.startMatch(1000);
  const [peli2, sheriff2] = e2.players;
  peli2.role = 'pelican';
  sheriff2.role = 'sheriff';
  e2.players.slice(2).forEach((p) => (p.alive = false));
  assert.equal(e2.checkWinConditions(5000), false, '1 Pelican vs 1 Sheriff is a real 1v1 combat duel and must continue!');
  assert.equal(e2.isFinalDuel(), true);
  assert.equal(e2.canRingEmergencyBell(sheriff2, 1000 + 60000), false, 'Bell must be disabled in 1v1 final duel');
  assert.equal(e2.canPlayerKill(sheriff2, 1000 + 4000), true, '1v1 final duel skips 16s opening lock (ready after 3s)');

  // Case 3: Deadlock guard — mutual kill leaves ONLY 1 Dodo (0 Geese, 0 Ducks, 0 Pelicans) -> settles cleanly!
  const e3 = new ManorGameEngine();
  e3.registerHuman('sid_end3', { name: '残局3' });
  e3.startMatch(1000);
  e3.players[0].role = 'dodo';
  e3.players.slice(1).forEach((p) => (p.alive = false));
  assert.equal(e3.checkWinConditions(5000), true, '0 Geese / 0 Ducks / 0 Pelicans must settle cleanly instead of hanging forever!');
  assert.equal(e3.phase, 'ended');
});

test('Rich AI-to-AI social interactions: buddy_up, warn_suspect, check_alibi, watch_cams, keep_distance & lure_isolate sync real movement & memory', () => {
  const engine = new ManorGameEngine();
  engine.registerHuman('sid_soc', { name: '互动测试' });
  engine.startMatch(1000);
  const [p1, p2, p3, duck] = engine.players;
  p1.role = 'goose';
  p2.role = 'goose';
  p3.role = 'goose';
  duck.role = 'duck';

  p1.x = 1040;
  p1.y = 710;
  p2.x = 1120;
  p2.y = 710;
  p1.suspectScores.set(p3.name, 42);

  // 1. Good player gets rich interaction menu (buddy_up, warn_suspect, check_alibi, watch_cams)
  const goodOpts = buildRoamInteractionOptions(p1, p2, '红毯宴会厅', engine);
  assert.ok(goodOpts.length >= 3, 'Good player must have >= 3 contextual social interaction options');
  assert.ok(goodOpts.some((o) => o.intent === 'buddy_up'), 'Should offer buddy_up');
  assert.ok(goodOpts.some((o) => o.intent === 'warn_suspect'), 'Should offer warn_suspect when holding a 3rd suspect');

  // 2. Duck gets lure_isolate + bluff options
  const duckOpts = buildRoamInteractionOptions(duck, p2, '红毯宴会厅', engine);
  assert.ok(duckOpts.some((o) => o.intent === 'lure_isolate'), 'Duck must have lure_isolate social move');

  // 3. Warning intel genuinely shares soft suspicion (+14) to partner!
  const beforeSus = p2.suspectScores.get(p3.name) || 0;
  syncActionWithChat(p1, p2, `${p2.name}留个心眼，${p3.name}刚才挺可疑的。`, null, engine, 6000, 'warn_suspect');
  assert.ok((p2.suspectScores.get(p3.name) || 0) > beforeSus, 'warn_suspect must share soft caution to partner');

  // 4. Agreeing to buddy_up activates real follow + shared trust clue!
  syncActionWithChat(p2, p1, `好啊${p1.name}，咱俩抱团互证！`, { intent: 'buddy_up' }, engine, 6500, 'reply');
  assert.equal(p2.ai.tactical.action, 'follow');
  assert.equal(p2.ai.tactical.targetId, p1.id);
  assert.ok(p2.clues.some((c) => c.text.includes('抱团')), 'Buddy agreement records mutual alibi clue');

  // 5. Agreeing to watch_cams sets goto 壁炉书房!
  syncActionWithChat(p1, p2, `走${p2.name}，去壁炉书房盯监控！`, { intent: 'watch_cams' }, engine, 7000, 'watch_cams');
  assert.equal(p1.ai.tactical.action, 'goto');
  assert.equal(p1.ai.tactical.roomName, '壁炉书房');

  // 6. Keep distance triggers real avoid order!
  syncActionWithChat(p1, duck, `${duck.name}别贴我后面，保持距离！`, null, engine, 7500, 'keep_distance');
  assert.equal(p1.ai.tactical.action, 'avoid');
  assert.equal(p1.ai.tactical.targetId, duck.id);

  // 7. Meeting dead-player & last-speaker awareness: NEVER ask dead/digested players or non-existent next speakers for routes!
  const [alive1, alive2, deadBody, aliveDuck, deadEaten] = engine.players;
  deadBody.alive = false;
  deadBody.diedRound = 1;
  deadEaten.alive = false;
  deadEaten.diedRound = 1;
  deadEaten.deathReason = '被鹈鹕(2号)吞食消化';
  engine.players.slice(5).forEach((p) => (p.alive = false));
  engine.startMeeting(alive1, 'body', deadBody.name, '肖像画廊', 9000);
  engine.phase = 'discuss';
  // Last speaker (at end of speakerQueue) must NOT say "先听后面报" or ask dead player for route!
  const lastId = engine.meeting.speakerQueue[engine.meeting.speakerQueue.length - 1];
  const lastSpeaker = engine.players.find((p) => p.id === lastId);
  engine.meeting.speakerIndex = engine.meeting.speakerQueue.length - 1;
  const lastOthers = [alive1, alive2, aliveDuck].filter((p) => p.id !== lastId).map((p) => p.name);
  const lastRes = engine.meetingBrain.runLocalDebate(lastSpeaker, engine, lastOthers);
  assert.equal(/先听后面|听3号|听5号/.test(lastRes.speech), false, `Last speaker must not ask dead/missing players to speak: ${lastRes.speech}`);
  const cleaned = sanitizeDeadRouteRequests('我在厨房做任务。先听5号补路线，3号也报一下。', engine);
  assert.equal(cleaned.includes('听5号补路线') || cleaned.includes('3号也报一下'), false, `Sanitizer must strip dead route requests, got: ${cleaned}`);
});

test('Settlement screen accuracy: Pelican win finalizes belly victims & kill count, headline matches survivors, Ducks report 0 tasks, civilians never say 验好', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_sum', { name: '结算校验' });
  e.startMatch(1000);
  const [peli, victimInBelly, lastGoose, duck] = e.players;
  peli.role = 'pelican';
  victimInBelly.role = 'goose';
  lastGoose.role = 'canadian';
  duck.role = 'morphling';
  duck.completedTasks.add(duck.tasks[0]); // even if set somehow, finishMatch must report 0 real tasks for Duck
  duck.alive = false;
  duck.deathReason = '圆桌投票放逐';
  e.players.slice(4).forEach((p) => (p.alive = false));

  peli.x = 1100;
  peli.y = 400;
  victimInBelly.x = 1120;
  victimInBelly.y = 400;
  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(e.pelicanSwallow(peli, victimInBelly, tEat), true);
  assert.equal(e.phase, 'ended', 'Swallowing down to 1 unarmed survivor must immediately settle Pelican win');
  assert.equal(e.summary.winner, 'pelican');
  assert.equal(e.summary.headline.includes('无人生还'), false, `Must NOT claim 无人生还 while ${lastGoose.name} survives`);
  assert.ok(e.summary.reason.includes(lastGoose.name), 'Reason must explain which unarmed survivor was suppressed');

  const rBelly = e.summary.roster.find((r) => r.id === victimInBelly.id);
  const rPeli = e.summary.roster.find((r) => r.id === peli.id);
  const rGoose = e.summary.roster.find((r) => r.id === lastGoose.id);
  const rDuck = e.summary.roster.find((r) => r.id === duck.id);
  assert.equal(rBelly.alive, false, 'Victim inside Pelican belly must be finalized as eliminated, NOT 存活至终局');
  assert.ok(rBelly.deathReason.includes('鹈鹕'), 'Belly victim must show Pelican digestion deathReason');
  assert.equal(rPeli.kills, 1, 'Pelican kill count must include finalized belly victim');
  assert.equal(rGoose.alive, true, 'Unarmed free survivor remains alive');
  assert.equal(rDuck.tasksDone, 0, 'Duck must never report completed real tasks on settlement screen');

  // Verify Morphling playbook no longer contains awkward "采样" phrasing
  const e2 = new ManorGameEngine();
  e2.registerHuman('sid_sum2', { name: '文案校验' });
  e2.startMatch(1000);
  const morph = e2.players.find((p) => p.role === 'morphling') || e2.players[0];
  morph.role = 'morphling';
  initRoundPlaybook(morph, e2);
  assert.equal((morph.ai.playbook?.summary || '').includes('采样'), false, 'Morphling playbook must not produce 采样路线 jargon');
});

test('Per-viewer event filtering & Dodo eject strip secrets for living players while omniscient viewers get full events', () => {
  const events = [];
  const e = new ManorGameEngine((ev) => events.push(ev));
  e.registerHuman('h_dodo', {
    name: '呆呆教练',
    spectator: false,
    llmConfig: { enabled: true, apiKey: 'sk-TOP-SECRET-KEY', baseUrl: 'https://example.com/v1', model: 'm' }
  });
  e.registerHuman('h_goose', { name: '路人教练', spectator: false });
  e.startMatch(1000);
  const [dodo, goose, bomber, morph] = e.players;
  dodo.role = 'dodo';
  goose.role = 'goose';
  bomber.role = 'demolitionist';
  morph.role = 'morphling';
  e.players.slice(4).forEach((p) => (p.role = 'goose'));

  // Living goose placed far across the manor from a kill / bomb / morph / task
  goose.x = 200;
  goose.y = 200;
  const killEv = {
    type: 'kill',
    killerId: bomber.id,
    killerName: bomber.name,
    victimId: morph.id,
    victimName: morph.name,
    color: morph.color,
    x: goose.x + 200,
    y: goose.y,
    lightsOut: false
  };
  const filteredKill = e.filterEventFor(killEv, goose.id, 20000);
  assert.ok(filteredKill, 'Nearby audible kill still delivers minimal audio trigger');
  assert.equal(filteredKill.killerId, undefined, 'Living viewer must NOT receive killerId');
  assert.equal(filteredKill.victimId, undefined, 'Living viewer must NOT receive victimId');
  assert.equal(filteredKill.color, undefined, 'Living viewer must NOT receive victim color');

  // Distant kill / bomb / door_locked / pelican_release / roam_chat / lights_fixed must NEVER leak to F12!
  const farKill = e.filterEventFor({ ...killEv, x: goose.x + 1200, y: goose.y + 900 }, goose.id, 20000);
  assert.equal(farKill, null, 'Distant inaudible kill must NOT leak coordinates to living coach');
  assert.equal(
    e.filterEventFor(
      { type: 'bomb_exploded', victimName: morph.name, planterName: bomber.name, roomName: '配电室', x: goose.x + 1200, y: goose.y + 900 },
      goose.id,
      20000
    ),
    null,
    'Distant bomb_exploded must NOT leak to living coach'
  );
  const nearBomb = e.filterEventFor(
    { type: 'bomb_exploded', victimName: morph.name, planterName: bomber.name, roomName: '配电室', x: goose.x + 200, y: goose.y },
    goose.id,
    20000
  );
  assert.deepEqual(nearBomb, { type: 'bomb_exploded', x: goose.x + 200, y: goose.y });
  assert.equal(
    e.filterEventFor({ type: 'pelican_release', pelicanName: dodo.name, freedNames: ['3号'], x: goose.x + 1200, y: goose.y + 900 }, goose.id, 20000),
    null,
    'Distant pelican_release must NOT leak Pelican identity across the manor'
  );
  const nearRelease = e.filterEventFor(
    { type: 'pelican_release', pelicanName: dodo.name, freedNames: ['3号'], x: goose.x + 120, y: goose.y },
    goose.id,
    20000
  );
  assert.deepEqual(nearRelease, { type: 'pelican_release', x: goose.x + 120, y: goose.y });
  assert.deepEqual(
    e.filterEventFor({ type: 'lights_fixed', by: bomber.name }, goose.id, 20000),
    { type: 'lights_fixed' },
    'lights_fixed must strip fixer identity'
  );
  assert.equal(
    e.filterEventFor({ type: 'door_locked', doorId: 'd1', doorName: '厨房门', x: goose.x + 1200, y: goose.y + 900 }, goose.id, 20000),
    null,
    'Distant door_locked must NOT leak remote door coordinates'
  );
  assert.equal(
    e.filterEventFor(
      { type: 'roam_chat', speakerId: bomber.id, targetId: morph.id, publicSpeakerId: bomber.id, x: goose.x + 1200, y: goose.y + 900, name: bomber.name, text: '私聊暗号' },
      goose.id,
      20000
    ),
    null,
    'Distant roam_chat must NOT leak private chat over WS events'
  );

  assert.equal(
    e.filterEventFor({ type: 'bomb_planted', planterId: bomber.id, targetId: goose.id, x: 200, y: 200 }, goose.id, 20000),
    null,
    'bomb_planted must only go to planter'
  );
  assert.ok(
    e.filterEventFor({ type: 'bomb_planted', planterId: bomber.id, targetId: goose.id, x: 200, y: 200 }, bomber.id, 20000),
    'Planter receives own bomb_planted'
  );
  assert.equal(
    e.filterEventFor({ type: 'task_done', playerId: dodo.id }, goose.id, 20000),
    null,
    'task_done must not leak task-doer identity to other living players'
  );

  // Witnessing morph_fx strips real playerId so disguised Morphling cannot be unmasked in DevTools
  morph.x = goose.x + 30;
  morph.y = goose.y;
  const seenMorph = e.filterEventFor({ type: 'morph_fx', playerId: morph.id, disguisedAs: '6号', x: morph.x, y: morph.y }, goose.id, 20000);
  assert.ok(seenMorph);
  assert.equal(seenMorph.playerId, undefined, 'Witnessed morph_fx must strip real seat playerId');

  // Eliminated coach defaults to suspense "guess" mode (zero secret leaks!) until explicitly choosing reveal -> spectator
  goose.alive = false;
  assert.equal(e.getViewerMode(goose.id), 'guess');
  assert.equal(e.filterEventFor(killEv, goose.id, 20000), null, 'Eliminated guess viewer must NOT receive hidden kill coords');
  e.choosePostElimMode(goose.id, 'reveal');
  assert.equal(e.getViewerMode(goose.id), 'spectator');
  assert.equal(e.filterEventFor(killEv, goose.id, 20000).killerId, bomber.id, 'Revealed spectator receives full event');
  goose.alive = true;
  e.humans.get(goose.id).revealedSpectator = false;
  e.humans.get(goose.id).eliminatedChoiceAck = false;

  // Dodo voted out: snapshot must NEVER contain coach apiKey, and returnToLobby clears ejectResult
  e.startMeeting(goose, 'bell', '', '红毯宴会厅', 25000);
  e.phase = 'vote';
  e.phaseEndsAt = 50000;
  for (const p of e.players) e.castVote(p.id, dodo.id, 26000);
  const snapOther = JSON.stringify(e.getSnapshotFor('h_goose', 26500));
  assert.equal(snapOther.includes('sk-TOP-SECRET-KEY'), false, 'API key must never appear in any snapshot');
  e.returnToLobby('h_dodo');
  assert.equal(e.ejectResult, null, 'returnToLobby must clear ejectResult');
});

test('Socket message whitelist blocks puppet commands while coach_whisper works and refreshes each round', () => {
  const e = new ManorGameEngine();
  e.registerHuman('c1', { name: '教练A', spectator: false });
  e.startMatch('c1', 1000);
  const me = e.players.find((p) => p.id === 'c1');
  me.role = 'goose';
  e.players.filter((p) => p !== me).forEach((p, i) => (p.role = i === 0 ? 'duck' : 'goose'));

  for (const blocked of ['input', 'complete_task', 'complete_power', 'vote', 'meeting_chat', 'ready_vote', 'roam_shout']) {
    assert.equal(e.handleClientMessage('c1', { type: blocked, taskId: TASKS[0].id, targetId: e.players[1].id }, 2000), false);
  }
  assert.equal(me.completedTasks.size, 0, 'Spoofed complete_task must not complete tasks');

  // Round 1 whisper works once, 2nd attempt in Round 1 fails, Round 2 roam refreshes whispersLeft to 1
  assert.equal(e.handleClientMessage('c1', { type: 'coach_whisper', text: '专心做任务' }, 3000), true);
  assert.equal(me.whispersLeft, 0);
  assert.equal(e.sendCoachWhisper('c1', '去拍铃开会', 3500).ok, false);

  e.startMeeting(me, 'bell', '', '红毯宴会厅', 20000);
  e.phase = 'vote';
  e.phaseEndsAt = 40000;
  for (const p of e.players) e.castVote(p.id, 'skip', 21000);
  assert.equal(e.phase, 'eject');
  e.step(0.033, 40000);
  assert.equal(e.phase, 'roam');
  assert.equal(me.whispersLeft, 1, 'New roam round must refresh coach whisper to 1');
  assert.equal(e.sendCoachWhisper('c1', '专心做任务', 41000).ok, true);
});

test('Bomb self/mate death is not credited as a kill; Canadian bombed forces planter auto-report after 1s', () => {
  const e = new ManorGameEngine();
  e.totalPlayers = 7;
  e.duckCount = 2;
  e.registerHuman('h1', { name: '测试', spectator: false });
  e.startMatch('h1', 1000);
  const [demo, mateDuck, canadian, goose2] = e.players;
  demo.role = 'demolitionist';
  mateDuck.role = 'duck';
  canadian.role = 'canadian';
  e.players.slice(3).forEach((p) => (p.role = 'goose'));

  const t0 = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  demo.x = 600;
  demo.y = 600;
  goose2.x = 620;
  goose2.y = 600;
  assert.equal(e.plantBomb(demo, goose2, t0), true);

  // Pass bomb back onto demolitionist and detonate: kills must stay 0!
  demo.x = 625;
  demo.y = 600;
  assert.equal(e.tryPassBomb(goose2, demo, t0 + 2500), true);
  e.stepBombs(t0 + BOMB_FUSE_SEC * 1000 + 100);
  assert.equal(demo.alive, false);
  assert.equal(demo.kills, 0, 'Self-bomb death must NOT credit planter with a kill');

  // Revive demo to test Canadian bomb auto-report
  demo.alive = true;
  demo.lastKillAt = 0;
  canadian.x = 630;
  canadian.y = 600;
  const t2 = t0 + 30000;
  assert.equal(e.plantBomb(demo, canadian, t2), true);
  const tBoom = t2 + BOMB_FUSE_SEC * 1000 + 50;
  e.stepBombs(tBoom);
  assert.equal(canadian.alive, false);
  assert.equal(demo.kills, 1, 'Enemy bomb kill credits 1 kill');
  assert.ok(e.pendingCanadianReport, 'Bombing Canadian must arm 1s forced auto-report on planter');
  e.step(0.033, tBoom + 1100);
  assert.equal(e.phase, 'alert');
  assert.equal(e.meeting.reporterId, demo.id, 'Planter must be forced to self-report Canadian bomb death');
});

test('Duck victory finalizes Pelican belly victims as dead, preserves swallowCount, and disconnect keeps AI alive', () => {
  const e = new ManorGameEngine();
  e.totalPlayers = 7;
  e.duckCount = 2;
  e.registerHuman('h_dc', {
    name: '掉线教练',
    spectator: false,
    llmConfig: { enabled: true, apiKey: 'sk-dc', baseUrl: 'https://x/v1', model: 'm' }
  });
  e.startMatch('h_dc', 1000);
  const [dcPlayer, duck1, duck2, peli, bellyGoose] = e.players;
  dcPlayer.role = 'goose';
  duck1.role = 'duck';
  duck2.role = 'duck';
  peli.role = 'pelican';
  bellyGoose.role = 'goose';
  e.players.slice(5).forEach((p) => {
    p.role = 'goose';
    p.alive = false;
  });

  // Disconnect timeout keeps autonomous AI fighter alive while clearing private llmConfig
  e.markHumanDisconnected('h_dc', 5000);
  e.step(0.033, 5000 + RECONNECT_GRACE_MS + 100);
  assert.equal(dcPlayer.alive, true, 'Timed-out coach AI must keep playing autonomously');
  assert.equal(dcPlayer.llmConfig, null, 'Timed-out coach private API config must be cleared');

  // Pelican swallows bellyGoose, then Ducks kill dcPlayer & peli -> wait: keep peli alive with bellyGoose inside when Ducks outnumber!
  const tEat = 60000;
  peli.x = 700;
  peli.y = 500;
  bellyGoose.x = 710;
  bellyGoose.y = 500;
  assert.equal(e.pelicanSwallow(peli, bellyGoose, tEat), true);
  dcPlayer.alive = false;
  // Living free non-ducks = 1 (peli), living ducks = 2 -> Duck victory while bellyGoose is still inside peli!
  assert.equal(e.checkWinConditions(tEat + 500), true);
  assert.equal(e.summary.winner, 'duck');
  const rBelly = e.summary.roster.find((r) => r.id === bellyGoose.id);
  const rPeli = e.summary.roster.find((r) => r.id === peli.id);
  assert.equal(rBelly.alive, false, 'Belly victim on Duck win must NOT display as surviving');
  assert.equal(rBelly.deathReason, '葬身鹈鹕腹中');
  assert.equal(rPeli.swallowCount, 1);
});

test('All 9 clickable skill-orb whisper phrases resolve to exact role actions or safe task fallback', () => {
  const e = new ManorGameEngine();
  e.registerHuman('h1', { name: '测试', spectator: false });
  e.startMatch('h1', 1000);
  const actor = e.players[0];
  e.players.slice(1).forEach((p) => (p.role = 'goose'));

  const cases = [
    ['duck', '找机会刀落单的人', 'strike'],
    ['duck', '现在拉闸停电', 'lights_out'],
    ['duck', '锁门困住落单的人', 'door_lock'],
    ['demolitionist', '给落单的人埋炸弹', 'strike'],
    ['morphling', '变形成别人去嫁祸', 'morph'],
    ['detective', '去验最可疑的人', 'inspect'],
    ['pelican', '找落单的人吞掉', 'pelican_eat'],
    ['goose', '去拍铃开会', 'call_bell'],
    ['goose', '专心做任务', 'do_task'],
    ['goose', '跟紧3号', 'follow'],
    ['goose', '别跟着3号', 'avoid'],
    ['goose', '不要贴着3号', 'avoid'],
    ['goose', '现在拉闸停电', 'do_task'] // graceful fallback when civilian gets a duck skill phrase
  ];
  for (const [role, phrase, expected] of cases) {
    actor.role = role;
    actor.inspectedThisRound = false;
    actor.meetingsLeft = 1;
    const order = interpretWhisperOrder(actor, e, phrase);
    assert.equal(order?.action, expected, `Role ${role} phrase "${phrase}" expected ${expected}, got ${order?.action}`);
  }
});

test('Fair AI perception removes CCTV/exit-vent/corner wallhacks, and whispers split into 1 roam + 1 meeting', async () => {
  const e = new ManorGameEngine();
  e.registerHuman('c_fair', { name: '公平测试', spectator: false });
  e.startMatch('c_fair', 1000);
  const [me, duck, prey, camWatcher] = e.players;
  me.role = 'goose';
  duck.role = 'duck';
  prey.role = 'goose';
  camWatcher.role = 'goose';
  e.players.slice(4).forEach((p) => {
    p.role = 'goose';
    p.x = 200;
    p.y = 1280;
  });

  // 1. Remote CCTV watcher in Study watching Kitchen cam: Duck in Kitchen has NO telepathic wallhack!
  const kitchenCam = CCTV_CAMERAS[1];
  duck.x = kitchenCam.x + 20;
  duck.y = kitchenCam.y;
  prey.x = kitchenCam.x + 55;
  prey.y = kitchenCam.y;
  camWatcher.x = SECURITY_DESK.x;
  camWatcher.y = SECURITY_DESK.y;
  e.setWatchingCams(camWatcher.id, 1);
  assert.equal(
    isSafeDuckKill(duck, prey, e, 25000),
    true,
    'Duck must NOT telepathically know someone across the manor is watching CCTV'
  );

  // 2. Exit-vent witness: Duck at entry vent cannot see through underground pipe to exit vent!
  const entryVent = VENTS[0];
  const exitVent = VENTS.find((v) => v.id === entryVent.to);
  duck.x = entryVent.x;
  duck.y = entryVent.y;
  camWatcher.watchingCamIndex = -1;
  camWatcher.x = exitVent.x + 40;
  camWatcher.y = exitVent.y;
  prey.x = 200;
  prey.y = 1280;
  me.x = 220;
  me.y = 1280;
  assert.equal(
    isSafeDuckVent(duck, entryVent, e, 26000),
    true,
    'Duck must NOT see through underground pipe to detect unseen exit-vent bystanders'
  );

  // 3. Split whispers: 1 action whisper in roam + 1 fresh debate/vote whisper when meeting starts!
  assert.equal(e.sendCoachWhisper('c_fair', '专心做任务', 27000).ok, true);
  assert.equal(me.whispersLeft, 0);
  assert.equal(e.sendCoachWhisper('c_fair', '去拍铃开会', 27500).ok, false, '2nd roam whisper blocked');

  e.startMeeting(me, 'bell', '', '红毯宴会厅', 28000);
  assert.equal(me.whispersLeft, 1, 'Meeting start refreshes a dedicated 1/1 meeting whisper');
  assert.equal(e.sendCoachWhisper('c_fair', `把票投给${duck.name}`, 29000).ok, true);
  assert.equal(me.whispersLeft, 0);
  assert.equal(e.sendCoachWhisper('c_fair', '再改票', 29500).ok, false, '2nd meeting whisper blocked');

  const votes = await e.meetingBrain.decideAllVotesParallel([me], e);
  assert.equal(votes[0].targetName, duck.name, 'Fresh meeting whisper overrides earlier roam task order');
});

test('3-player buddy pair votes out bell-digesting Pelican (zero false clause accusations), walking buddies never repeat first-encounter chat, roam "刀" does not force vote', () => {
  // 1. Clause-level accusation parser must NOT accuse 4号 when sentence says "礼拜堂见4号，投1号验"
  const acc = extractAccusedTargets('我玻璃花房礼拜堂来回，礼拜堂见4号，5号无尸像鹈鹕，投1号验。', ['1号', '4号']);
  assert.equal(acc.has('4号'), false, 'Seeing 4号 in another clause must NEVER accuse 4号');
  assert.ok((acc.get('1号') || 0) >= 22, 'Explicit 投1号 must accuse 1号');
  assert.equal(extractDeclaredVote('礼拜堂见4号，投1号验。', ['1号', '4号']), '1号');

  // 2. Exact playtest scenario: 4号 (Sheriff) & 6号 (Canadian) walked together; 1号 (Pelican) ate 5号 and rang bell!
  const e = new ManorGameEngine();
  e.registerHuman('sid_3p', { name: '残局验证' });
  e.startMatch('sid_3p', 1000);
  const [peli, deadDuck, deadDet, sheriff, eatenGoose, canadian] = e.players;
  peli.role = 'pelican';
  deadDuck.role = 'morphling';
  deadDet.role = 'detective';
  sheriff.role = 'sheriff';
  eatenGoose.role = 'goose';
  canadian.role = 'canadian';
  deadDuck.alive = false;
  deadDet.alive = false;

  // Sheriff & Canadian co-traveled together in 玻璃花房 & 古堡礼拜堂
  sheriff.ai.coTravelCounts = new Map([[canadian.name, 5]]);
  canadian.ai.coTravelCounts = new Map([[sheriff.name, 5]]);
  sheriff.ai.roomHistory = ['红毯宴会厅', '玻璃花房', '古堡礼拜堂'];
  canadian.ai.roomHistory = ['红毯宴会厅', '玻璃花房', '古堡礼拜堂'];
  sheriff.ai.sightings = [{ name: canadian.name, room: '古堡礼拜堂', at: 20000 }];
  canadian.ai.sightings = [{ name: sheriff.name, room: '古堡礼拜堂', at: 20000 }];

  // Pelican eats 5号 and immediately rings emergency bell -> 5号 digested without body!
  peli.x = 1280;
  peli.y = 900;
  eatenGoose.x = 1300;
  eatenGoose.y = 900;
  assert.equal(e.pelicanSwallow(peli, eatenGoose, 25000), true);
  e.startMeeting(peli, 'bell', '', '红毯宴会厅', 26000);
  e.phase = 'vote';
  e.meeting.transcript.push(
    { id: 's1', speakerId: peli.id, speakerName: peli.name, text: '我在礼拜堂见4号6号，5号无尸像鹈鹕，先听4号说。' },
    { id: 's2', speakerId: sheriff.id, speakerName: sheriff.name, text: '我警长明跳，玻璃花房礼拜堂见6号，5号无尸是鹈鹕吞的，6号别投错。' },
    { id: 's3', speakerId: canadian.id, speakerName: canadian.name, text: '我玻璃花房礼拜堂来回，礼拜堂见4号，5号无尸像鹈鹕，投1号验。' }
  );
  const sheriffVote = e.meetingBrain.decideLocalVote(sheriff, e, [peli.name, canadian.name]);
  const canadianVote = e.meetingBrain.decideLocalVote(canadian, e, [peli.name, sheriff.name]);
  assert.equal(sheriffVote, peli.name, `Sheriff must vote bell-digesting Pelican 1号, not split onto buddy ${sheriffVote}`);
  assert.equal(canadianVote, peli.name, `Canadian must follow own declared vote 1号, not vote buddy ${canadianVote}`);

  // 3. Companion anti-amnesia: two AIs already walking together get continuation options, NOT "邀请组队抱团" / "你刚从哪来"
  sheriff.ai.tactical = { action: 'follow', targetId: canadian.id, expiresAt: 40000 };
  assert.equal(isAlreadyTogether(sheriff, canadian, 30000), true);
  const compOpts = buildRoamInteractionOptions(sheriff, canadian, '古堡礼拜堂', e, 30000);
  assert.equal(compOpts.some((o) => o.label.includes('邀请组队抱团') || o.label.includes('互相报路线')), false, 'Walking companions must not get first-encounter prompts');
  assert.ok(compOpts.some((o) => o.label.includes('下一站') || o.label.includes('分头')), 'Walking companions should get continuation options');

  // 4. Roam whisper containing "刀" (e.g. "提防6号刀人") must NOT force Round-Table vote when scope is 'roam'
  sheriff.coachWhisper = { text: `防${canadian.name}刀你`, at: 15000, scope: 'roam' };
  const voteWithRoamWarn = e.meetingBrain.decideLocalVote(sheriff, e, [peli.name, canadian.name]);
  assert.equal(voteWithRoamWarn, peli.name, 'Roam whisper mentioning 刀 must not hijack Round-Table vote onto buddy');
});

test('Smart Morphling AI: stealth-morphs proactively before kill, avoids morphing into own victim, and executes framing kills in front of third-party witnesses', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_sm', { name: '聪明变形鸭' });
  e.startMatch('sid_sm', 1000);
  const [morph, framed, victim, witness] = e.players;
  morph.role = 'morphling';
  framed.role = 'goose';
  victim.role = 'goose';
  witness.role = 'goose';
  e.players.slice(4).forEach((p) => {
    p.role = 'goose';
    p.x = 2400;
    p.y = 1700;
  });

  // 1. Stealth proactive morph: Morphling sampled `framed`, moved to empty Observatory, kill lock <= 4.5s left -> proactively morphs!
  morph.x = 240;
  morph.y = 180;
  framed.x = 260;
  framed.y = 180;
  assert.equal(e.sampleForMorph(morph, framed, 5000), true);
  framed.x = 1280;
  framed.y = 900;
  victim.x = 1280;
  victim.y = 950;
  witness.x = 1240;
  witness.y = 900;
  const tSoon = 1000 + (OPENING_KILL_LOCK_SEC - 3) * 1000;
  e.step(0.033, tSoon);
  assert.ok(morph.morph && morph.morph.targetId === framed.id, 'Morphling must proactively stealth-morph in empty room when kill is almost ready');

  // 2. Framing kill safety check: disguised as `framed`, killing `victim` in front of 3rd-party `witness` IS allowed!
  morph.x = 1200;
  morph.y = 710;
  victim.x = 1240;
  victim.y = 710;
  witness.x = 1060;
  witness.y = 710;
  framed.x = 2400;
  framed.y = 1700;
  const tKill = tSoon + 3500;
  assert.equal(isSafeDuckKill(morph, victim, e, tKill), true, 'Disguised Morphling should take framing kill on 3rd victim in front of 1 bystander');
  // Never kill in front of the REAL `framed` player (would expose twin!), nor kill `framed` themselves as a framing kill!
  assert.equal(isSafeDuckKill(morph, framed, e, tKill), false, 'Disguised Morphling must not treat killing the mimicked player in front of a witness as a framing kill');
  framed.x = 1120;
  framed.y = 710;
  assert.equal(isSafeDuckKill(morph, victim, e, tKill), false, 'Disguised Morphling must not face-kill when the REAL mimicked player is watching');

  // 3. Never waste morph turning into the exact isolated victim we are about to stab!
  morph.morph = null;
  morph.lastMorphAt = 0;
  morph.morphSample = { targetId: victim.id, name: victim.name, color: victim.color, hat: victim.hat, at: tKill };
  witness.x = 2400;
  witness.y = 1700;
  framed.x = 2400;
  framed.y = 1700;
  morph.x = 1200;
  morph.y = 710;
  victim.x = 1240;
  victim.y = 710;
  e.step(0.033, tKill + 4000);
  assert.equal(victim.alive, false, 'Morphling kills isolated victim cleanly');
  assert.equal(morph.morph, null, 'Morphling must NOT waste morph turning into the victim it is killing');

  // 4. Local stack-kill debate speech must NEVER chop off the suspect name mid-sentence!
  const e3 = new ManorGameEngine();
  e3.registerHuman('sid_st', { name: '混刀台词' });
  e3.startMatch('sid_st', 1000);
  const [w3, v3, s3] = e3.players;
  w3.role = 'goose';
  v3.role = 'goose';
  s3.role = 'duck';
  w3.addClue(
    `当面亲眼看见${v3.name}在「古典图书馆」遭遇人群混刀！案发瞬间贴在${v3.name}身边的只有：${s3.name}（凶手必在其中）`,
    s3.name,
    120,
    5000,
    true
  );
  v3.alive = false;
  e3.startMeeting(w3, 'body', v3.name, '古典图书馆', 6000);
  const stRes = e3.meetingBrain.runLocalDebate(w3, e3, e3.players.filter((p) => p.alive && p.id !== w3.id).map((p) => p.name));
  assert.equal(stRes.speech.includes('身边的！'), false, `Stack-kill speech must not truncate mid-sentence: ${stRes.speech}`);
  assert.ok(stRes.speech.includes(`只有${s3.name}`), `Stack-kill speech must include complete suspect name: ${stRes.speech}`);
});

function openCoachMeeting() {
  const game = new ManorGameEngine();
  game.registerHuman('coach');
  game.startMatch(1000);
  const [player] = game.players;
  game.players.forEach((p, i) => { p.role = i === 1 ? 'duck' : 'goose'; });
  game.startMeeting(player, 'bell', '', '红毯宴会厅', 20000);
  game.phase = 'discuss';
  return { game, player };
}

test('Sheriff distinguishes witnessed rescues from denials, questions and hearsay', async t => {
  const { game, player } = openCoachMeeting();
  player.role = 'sheriff';
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let prompt;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    prompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '投票：skip' } }] });
  });
  const others = game.players.slice(1).map(p => p.name);
  const speaker = game.players[3];
  for (const [text, confirmed] of [
    ['没人看见2号刀了鹈鹕救人。', false],
    ['我看见2号刀了鹈鹕救人了吗？', false],
    ['我没亲眼看见2号刀了鹈鹕救人。', false],
    ['听说2号刀了鹈鹕救人。', false],
    ['我猜是2号刀了鹈鹕救人。', false],
    ['6号是鹈鹕。我看见2号刀了3号。', false],
    ['6号是鹈鹕，2号刀了6号把我救出来。', true],
    ['我在礼拜堂亲眼看见2号刀死鹈鹕救人。', true]
  ]) {
    game.meeting.transcript = [{ speakerId: speaker.id, speakerName: speaker.name, text }];
    await game.meetingBrain.decideAllVotesParallel([player], game);
    assert.equal(prompt.includes('警长交叉核实'), confirmed, text);
    const speech = game.meetingBrain.runLocalDebate(player, game, others).speech;
    assert.equal(speech.includes('带刀杀鹈鹕'), confirmed, text);
    if (!text.includes('刀了3号')) {
      assert.equal(game.meetingBrain.decideLocalVote(player, game, others) === '2号', confirmed, text);
    }
  }
  game.meeting.transcript = [{ speakerId: speaker.id, speakerName: speaker.name, text: '我没亲眼看见2号刀了鹈鹕救人。' }];
  recordRoundMemory(game, { ejected: false });
  assert.deepEqual(game.meetingHistory.at(-1).hardAccusations, []);
});

test('Chat route and warning memories identify a speaker by their visible seat', () => {
  const { game, player } = openCoachMeeting();
  const [, listener, face, suspect] = game.players;
  listener.role = 'goose';
  player.role = 'morphling';
  player.morph = { name: face.name, expiresAt: 40000 };
  syncActionWithChat(player, listener, '我刚从庄园厨房来', null, game, 30000, 'chat');
  syncActionWithChat(player, listener, suspect.name + '可疑', null, game, 30000, 'warn_suspect');
  for (const clue of listener.clues.slice(-2)) {
    assert.ok(clue.text.includes(face.name) && !clue.text.includes(player.name), clue.text);
  }
});

test('Agreeing to walk together records the same promise for every faction, without an alibi', () => {
  for (const role of ['goose', 'morphling', 'pelican']) {
    const { game, player } = openCoachMeeting();
    const [, partner, face] = game.players;
    player.role = role;
    partner.role = 'goose';
    if (role === 'morphling') player.morph = { name: face.name, expiresAt: 40000 };
    syncActionWithChat(player, partner, '行，咱们一起走', { intent: 'buddy_up' }, game, 30000, 'reply');
    for (const [seat, name] of [[partner, role === 'morphling' ? face.name : player.name], [player, partner.name]]) {
      assert.ok(seat.clues.some(c => c.text.includes(name) && c.text.includes('约定抱团')));
      assert.equal(seat.suspectScores.get(name) || 0, 0);
    }
  }
});

test('On-site and CCTV witnesses can identify only bystanders visible to them', () => {
  const { game } = openCoachMeeting();
  const [actor, victim, direct, remote, bystander] = game.players;
  const cam = CCTV_CAMERAS[0];
  game.players.forEach(p => Object.assign(p, { role: 'goose', x: 2300, y: 1200 }));
  actor.role = bystander.role = 'duck';
  for (const p of [actor, victim, direct, bystander]) Object.assign(p, { x: cam.x, y: cam.y });
  Object.assign(remote, { x: SECURITY_DESK.x, y: SECURITY_DESK.y, watchingCamIndex: 0 });
  game.recordInstantWitnesses('vent', actor, null, cam.x, cam.y, cam.name, 30000);
  const atScene = direct.hardClues.at(-1).text;
  const fromCam = remote.hardClues.at(-1).text;
  assert.ok(!atScene.includes(remote.name) && atScene.includes(bystander.name), atScene);
  assert.ok(fromCam.includes('监控') && fromCam.includes(direct.name), fromCam);
});

test('A witness recognizes their own double without learning the disguised seat', () => {
  for (const distance of [35, 200]) {
    const { game, player } = openCoachMeeting();
    const [, duck, victim] = game.players;
    for (const seat of game.players) Object.assign(seat, { x: 200, y: 140 });
    Object.assign(player, { x: 1280 - distance, y: 1110 });
    Object.assign(duck, { role: 'morphling', x: 1275, y: 1110, morph: { name: player.name, expiresAt: 50000 } });
    Object.assign(victim, { x: 1280, y: 1110 });
    game.recordInstantWitnesses('duck_kill', duck, victim, victim.x, victim.y, '古堡礼拜堂', 30000);
    const clue = player.hardClues.at(-1);
    assert.match(clue.text, /我的样子/);
    assert.ok(clue.text.includes(victim.name) && !clue.text.includes(duck.name));
    assert.equal(clue.target, null);
    assert.equal(player.suspectScores.get(player.name) || 0, 0);
  }
});

test('A three-seat model vote may accuse a former walking partner', async t => {
  const { game, player } = openCoachMeeting();
  const buddy = game.players[1];
  game.players.slice(3).forEach(p => { p.alive = false; });
  player.ai.coTravelCounts = new Map([[buddy.name, 5]]);
  game.phase = 'vote';
  game.meeting.transcript.push({ speakerId: player.id, speakerName: player.name, text: '我投' + buddy.name });
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '投票：' + buddy.name } }] }));
  const [vote] = await game.meetingBrain.decideAllVotesParallel([player], game);
  assert.equal(vote.source, 'llm');
  assert.equal(vote.targetName, buddy.name);
});

test('Standing together at spawn gives no walking alibi; sustained movement together does', () => {
  const { game, player } = openCoachMeeting();
  const partner = game.players[2];
  game.players.slice(1).forEach(p => Object.assign(p, ROOM_ANCHORS['庄园厨房']));
  Object.assign(player, { x: 1000, y: 230 });
  Object.assign(partner, { x: 1060, y: 230 });
  for (let i = 0; i < 6; i++) updateWitnessLog(player, game, 21000 + i * 1000);
  assert.equal(player.ai.coTravelCounts.get(partner.name) || 0, 0);
  for (let i = 0; i < 5; i++) {
    player.x += 35;
    partner.x += 35;
    updateWitnessLog(player, game, 27000 + i * 1000);
  }
  assert.ok(player.ai.coTravelCounts.get(partner.name) >= 4);
  assert.ok(player.clues.some(c => c.target === partner.name && c.text.includes('同行')));
});

test('The voting prompt includes eyewitness memories of the victim and closes the speaking queue', async t => {
  const { game, player } = openCoachMeeting();
  const victim = game.players.at(-1);
  victim.alive = false;
  game.phase = 'vote';
  game.meeting.victimName = victim.name;
  player.ai.sightings = [{ name: victim.name, room: '肖像画廊', at: Date.now() }];
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let prompt;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    prompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '投票：skip' } }] });
  });
  await game.meetingBrain.decideAllVotesParallel([player], game);
  assert.ok(prompt.includes('在肖像画廊见过' + victim.name));
  assert.doesNotMatch(prompt, /后置位未发言|我是末置位/);
});

test('A stack-kill witness reports the original victim and room at a later bell or body meeting', () => {
  const { game, player } = openCoachMeeting();
  const [, victim, suspect, secondSuspect, otherVictim] = game.players;
  victim.alive = false;
  const names = game.players.filter(p => p.alive && p !== player).map(p => p.name);
  for (const suspects of [[suspect], [suspect, secondSuspect]]) {
    player.clues = [];
    player.hardClues = [];
    const seats = suspects.map(p => p.name).join('、');
    player.addClue(`通过保安室监控亲眼看见${victim.name}在「古典图书馆」遭遇人群混刀！案发瞬间贴在${victim.name}身边的只有：${seats}（凶手必在其中）`,
      suspects.length === 1 ? suspect.name : null, suspects.length === 1 ? 120 : 0, 15000, true);
    for (const reason of ['bell', 'body']) {
      Object.assign(game.meeting, { reason, location: '红毯宴会厅', victimName: reason === 'body' ? otherVictim.name : '' });
      const { speech } = game.meetingBrain.runLocalDebate(player, game, names);
      assert.ok(speech.includes('古典图书馆') && speech.includes(victim.name) && speech.includes(seats), speech);
      assert.ok(!speech.includes('红毯宴会厅') && !speech.includes(otherVictim.name), speech);
    }
  }
});

test('A closed door blocks morph sampling until it opens', () => {
  const { game, player } = openCoachMeeting();
  game.phase = 'roam';
  const target = game.players[1];
  Object.assign(player, { role: 'morphling', x: 1290, y: 420 });
  Object.assign(target, { role: 'goose', x: 1290, y: 505 });
  game.doorLocks.set('door_lib', 30000);
  assert.equal(game.sampleForMorph(player, target, 25000), false);
  assert.equal(game.sampleForMorph(player, target, 30001), true);
});

test('Moving unseen opponents cannot change the room chosen by a hunting duck', t => {
  const { game, player } = openCoachMeeting();
  game.phase = 'roam';
  player.role = 'duck';
  Object.assign(player, ROOM_ANCHORS['星空观象台']);
  t.mock.method(Math, 'random', () => 0.42);
  function patrolWithOpponentsIn(room) {
    for (const p of game.players.slice(1)) Object.assign(p, ROOM_ANCHORS[room], { role: 'goose' });
    player.ai.roamTarget = null;
    stepAIRoam(player, game, 0, 30000);
    return player.ai.roamTarget?.roomName;
  }
  const first = patrolWithOpponentsIn('庄园厨房');
  assert.ok(first);
  assert.equal(patrolWithOpponentsIn('月光后花园'), first);
  player.ai.sightings = [{ name: game.players[1].name, room: '古典图书馆', at: 26000 }];
  assert.equal(patrolWithOpponentsIn('月光后花园'), '古典图书馆');
});

test('A reported sighting and an accusation in the same speech have different targets', () => {
  const { game, player } = openCoachMeeting();
  const [, seen, accused, listener] = game.players;
  seen.role = 'dodo';
  game.meeting.transcript.push({ speakerId: player.id, speakerName: player.name,
    text: `我在花园碰见过${seen.name}。这轮我直接出${accused.name}。` });
  const speechFor = p => game.meetingBrain.runLocalDebate(p, game, game.players.filter(q => q !== p).map(q => q.name)).speech;
  assert.doesNotMatch(speechFor(seen), /别乱踩/);
  assert.match(speechFor(accused), /盘错了/);
  assert.ok(speechFor(listener).includes(accused.name), 'Follow-up refers to the accused seat');
});

test('Meeting orders distinguish a mentioned seat from the intended vote', async () => {
  for (const [text, expected] of [
    ['先听2号报路线，这轮先弃票', 'skip'],
    ['别投4号，出2号！', '2号'],
    ['出2号，听4号报路线', '2号'],
    ['别弃票，投给4号', '4号']
  ]) {
    const { game, player } = openCoachMeeting();
    assert.equal(game.sendCoachWhisper(player.id, text).ok, true);
    const [vote] = await game.meetingBrain.decideAllVotesParallel([player], game);
    assert.equal(vote.targetName, expected, text);
  }
});

test('A vote already being decided cannot consume a coach whisper', () => {
  const { game, player } = openCoachMeeting();
  game.phase = 'vote';
  assert.equal(game.sendCoachWhisper(player.id, '投给2号').ok, false);
  assert.equal(player.whispersLeft, 1);
});

test('A model-backed seat follows explicit vote, skip and protection instructions', async t => {
  const { game, player } = openCoachMeeting();
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '投票：4号' } }] }));
  for (const [text, expected] of [['别投4号，出2号', '2号'], ['先听4号，先弃票', 'skip'], ['别投4号', 'skip']]) {
    player.coachWhisper = { scope: 'meeting', text };
    const [vote] = await game.meetingBrain.decideAllVotesParallel([player], game);
    assert.equal(vote.targetName, expected, text);
  }
});

test('The final good speaker announces the actual built-in three-seat decision', async () => {
  const { game, player } = openCoachMeeting();
  const [buddy, outsider] = game.players.slice(1);
  game.players.slice(3).forEach(p => { p.alive = false; });
  player.ai.coTravelCounts = new Map([[buddy.name, 4]]);
  game.meeting.speakerQueue = [buddy.id, outsider.id, player.id];
  const result = await game.meetingBrain.generateSpeechStream(player, game);
  const [vote] = await game.meetingBrain.decideAllVotesParallel([player], game);
  assert.equal(vote.targetName, outsider.name);
  assert.equal(extractDeclaredVote(result.speech, [buddy.name, outsider.name]), vote.targetName, result.speech);
});

test('An unreported death does not disclose its hidden cause to meeting brains', async t => {
  const { game, player } = openCoachMeeting();
  const [, reporter, missing] = game.players;
  game.meeting.reporterName = reporter.name;
  missing.alive = false;
  missing.diedRound = game.meeting.round;
  const others = game.players.filter(p => p.alive && p !== player).map(p => p.name);
  const prompts = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    prompts.push(JSON.parse(options.body).messages.at(-1).content);
    return Response.json({ choices: [{ message: { content: '投票：skip' } }] });
  });
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  const localVotes = [];
  for (const reason of ['被刀杀', '被鹈鹕吞食消化']) {
    missing.deathReason = reason;
    localVotes.push(game.meetingBrain.decideLocalVote(player, game, others));
    await game.meetingBrain.decideAllVotesParallel([player], game);
  }
  assert.equal(prompts[0], prompts[1], 'Public evidence is identical');
  assert.equal(localVotes[0], localVotes[1]);
});

test('A model returning only private thoughts cannot expose them as public speech', async t => {
  const { game, player } = openCoachMeeting();
  player.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '心声：藏好身份\n准备甩锅给报警人' } }] }));
  const previews = [];
  const result = await game.meetingBrain.generateSpeechStream(player, game, s => previews.push(s));
  assert.ok(result.speech);
  assert.doesNotMatch([result.speech, ...previews].join(' '), /藏好身份|准备甩锅/);
});

test('Morphling multi-face memory, stealth morph, live morph/revert witness reaction, twin detection, and instant 1v1 wolf-vs-civilian settlement', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_mf', { name: '记忆变身' });
  e.startMatch('sid_mf', 1000);
  const [morph, g1, g2, witness] = e.players;
  morph.role = 'morphling';
  g1.role = 'goose';
  g2.role = 'goose';
  witness.role = 'goose';
  e.players.slice(4).forEach((p) => {
    p.role = 'goose';
    p.x = 2400;
    p.y = 1700;
  });

  // 1. Multi-face memory: spending ~2.5s near g1 AND ~2.5s near g2 memorizes BOTH faces!
  morph.x = 1200;
  morph.y = 710;
  g1.x = 1280;
  g1.y = 710;
  g2.x = 2400;
  g2.y = 1700;
  witness.x = 2400;
  witness.y = 1700;
  for (let i = 0; i < 6; i++) e.updateMorphMemory(morph, 0.5, 5000 + i * 500);
  g1.x = 2400;
  g1.y = 1700;
  g2.x = 1280;
  g2.y = 710;
  for (let i = 0; i < 6; i++) e.updateMorphMemory(morph, 0.5, 9000 + i * 500);
  const remembered = e.getRememberedMorphTargets(morph).map((m) => m.targetId);
  assert.ok(remembered.includes(g1.id) && remembered.includes(g2.id), 'Morphling must memorize multiple living faces over time');

  // 2. Tactical morph order MUST NOT transform in front of watching bystander!
  morph.ai.tactical = { action: 'morph', targetId: g1.id, expiresAt: 60000 };
  witness.x = 1270;
  witness.y = 710;
  g2.x = 2400;
  g2.y = 1700;
  e.step(0.033, 30000);
  assert.equal(morph.morph, null, 'Morphling must NOT transform right in front of a watching bystander');

  // 3. If Morphling DOES transform (or revert) in front of witness -> instant 120 hard clue + bubble + bell reaction!
  assert.equal(e.activateMorph(morph, 31000, g1.id), true);
  assert.equal(morph.morph.targetId, g1.id);
  assert.ok(witness.hardClues.some((c) => c.target === morph.name && c.text.includes('当面变身')), 'Witness must catch live transform with hard clue');
  assert.ok(witness.bubbleText.includes('变身'), 'Witness must react visibly with shock bubble');

  // Live demorph right in front of another witness (g2) -> caught immediately!
  g2.x = 1270;
  g2.y = 710;
  witness.x = 2400;
  witness.y = 1700;
  e.step(0.033, morph.morph.expiresAt + 100);
  assert.equal(morph.morph, null);
  assert.ok(g2.hardClues.some((c) => c.target === morph.name && c.text.includes('现出真身')), 'Witness must catch live demorph with hard clue');

  // 4. Twin / Own-Double detection: seeing TWO copies of g1 OR seeing your OWN face alerts AIs immediately!
  morph.lastMorphAt = 0;
  morph.x = 240;
  morph.y = 180;
  g1.x = 2400;
  g1.y = 1700;
  g2.x = 2400;
  g2.y = 1700;
  assert.equal(e.activateMorph(morph, 65000, g1.id), true); // morph silently into g1 in empty Observatory
  // Place disguised morph + real g1 + witness together in Dining Hall -> witness sees TWO g1s, and g1 sees OWN double!
  morph.x = 1150;
  morph.y = 710;
  g1.x = 1230;
  g1.y = 710;
  witness.x = 1190;
  witness.y = 710;
  witness.ai.lastScanAt = 0;
  g1.ai.lastScanAt = 0;
  updateWitnessLog(witness, e, 66000);
  updateWitnessLog(g1, e, 66000);
  assert.ok(witness.ai.spottedFakeOf.has(g1.name), 'Bystander seeing two identical seats must flag Morphling twin');
  assert.ok(witness.hardClues.some((c) => c.text.includes(`两个【${g1.name}】`)), 'Twin hard clue must be recorded');
  assert.ok(g1.ai.spottedFakeOf.has(g1.name), 'Player seeing their OWN face must flag Morphling imposter');
  assert.ok(g1.hardClues.some((c) => c.text.includes(`假冒我(${g1.name})`)), 'Own-double hard clue must be recorded');

  // 5. 1 Morphling vs 1 Civilian settles IMMEDIATELY on kill & accelerates eject transition after vote!
  const eWin = new ManorGameEngine();
  eWin.registerHuman('sid_1v1', { name: '一狼一民' });
  eWin.startMatch('sid_1v1', 1000);
  const [wolf, civ1, civ2] = eWin.players;
  wolf.role = 'morphling';
  civ1.role = 'goose';
  civ2.role = 'goose';
  eWin.players.slice(3).forEach((p) => (p.alive = false));
  wolf.x = 1200;
  wolf.y = 710;
  civ2.x = 1230;
  civ2.y = 710;
  assert.equal(eWin.tryKill(wolf, civ2, 25000), true);
  assert.equal(eWin.phase, 'ended', '1 Morphling vs 1 Civilian after kill must settle IMMEDIATELY');
  assert.equal(eWin.summary.winner, 'duck');

  const eVote = new ManorGameEngine();
  eVote.registerHuman('sid_1v1v', { name: '放逐一狼一民' });
  eVote.startMatch('sid_1v1v', 1000);
  const [vw, vc1, vc2] = eVote.players;
  vw.role = 'morphling';
  vc1.role = 'goose';
  vc2.role = 'goose';
  eVote.players.slice(3).forEach((p) => (p.alive = false));
  eVote.startMeeting(vc1, 'bell', '', '红毯宴会厅', 25000);
  eVote.phase = 'vote';
  eVote.castVote(vw.id, vc2.id, 26000);
  eVote.castVote(vc1.id, vc2.id, 26000);
  eVote.castVote(vc2.id, vw.id, 26000);
  assert.equal(eVote.phase, 'eject');
  assert.ok(eVote.ejectResult.subtitle.includes('胜负已定'), 'Decided 1v1 eject announces imminent settlement');
  assert.ok(eVote.phaseEndsAt - 26000 <= 2300, 'Decided 1v1 eject shortens transition delay');
  eVote.step(0.033, eVote.phaseEndsAt + 50);
  assert.equal(eVote.phase, 'ended');
  assert.equal(eVote.summary.winner, 'duck');
});

test('Special role AI concepts: Pelican swallow triggers Sheriff hunt (not bell) & Goose flee, Pelican rescue records clue, Bomber arm recalls close contact without framing passer', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_roles', { name: '全职业概念' });
  e.startMatch('sid_roles', 1000);
  const [peli, victim, sheriff, goose, bomber, passer] = e.players;
  peli.role = 'pelican';
  victim.role = 'goose';
  sheriff.role = 'sheriff';
  goose.role = 'goose';
  bomber.role = 'demolitionist';
  passer.role = 'goose';

  // 1. Pelican swallows victim in front of Sheriff & Goose: Sheriff hunts Pelican (NOT bell!), Goose flees & bubbles!
  peli.x = 1200;
  peli.y = 710;
  victim.x = 1230;
  victim.y = 710;
  sheriff.x = 1100;
  sheriff.y = 710;
  goose.x = 1120;
  goose.y = 710;
  bomber.x = 2400;
  bomber.y = 1700;
  passer.x = 2400;
  passer.y = 1700;
  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(e.pelicanSwallow(peli, victim, tEat), true);
  assert.equal(sheriff.ai.tactical.action, 'strike', 'Sheriff seeing Pelican swallow MUST hunt Pelican to rescue belly victim, not ring bell');
  assert.equal(sheriff.ai.tactical.targetId, peli.id);
  assert.equal(goose.ai.tactical.action, 'avoid', 'Unarmed Goose seeing Pelican swallow flees to avoid being eaten next');
  assert.ok(goose.bubbleText.includes('吞了'), 'Witness pops visible reaction bubble on Pelican swallow');

  // 2. Sheriff kills Pelican -> victim freed with survival clue + relief bubble + Sheriff trust!
  sheriff.x = 1190;
  sheriff.y = 710;
  assert.equal(e.tryKill(sheriff, peli, tEat + 500), true);
  assert.equal(victim.swallowedBy, null);
  assert.ok(victim.hardClues.some((c) => c.text.includes('救出来复活')), 'Freed belly victim remembers Pelican & rescue');
  assert.ok(victim.bubbleText.includes('死里逃生'), 'Freed victim pops relief bubble');

  // 3. Bomber plants bomb on passer while standing right next to passer -> 1.8s later passer recalls close contact `bomber`!
  bomber.x = 600;
  bomber.y = 600;
  passer.x = 640;
  passer.y = 600;
  goose.x = 2400;
  goose.y = 1700;
  passer.ai.lastScanAt = 0;
  updateWitnessLog(passer, e, tEat + 1000);
  assert.equal(e.plantBomb(bomber, passer, tEat + 1200), true);
  e.stepBombs(tEat + 3200);
  assert.ok(passer.clues.some((c) => c.target === bomber.name && c.text.includes('刚贴近过我的只有')), 'Initial bomb victim recalls close contact when bomb arms');

  // Passing bomb to goose must NOT falsely add positive bomber suspicion onto panicked passer!
  goose.x = 660;
  goose.y = 600;
  const preSus = goose.suspectScores.get(passer.name) || 0;
  assert.equal(e.tryPassBomb(passer, goose, tEat + 3400), true);
  assert.equal(goose.suspectScores.get(passer.name) || 0, preSus, 'Hot-potato bomb pass must not falsely frame panicked Good passer');
});

test('Audit regression fixes: eyewitness callouts never trigger false route-lie flags, twin sighting overrides framed hard clue, and Bomber flees cleanly after plant', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_audit', { name: '对局审计' });
  e.startMatch('sid_audit', 1000);
  const [checker, eyewitness, framedGoose, morphling, bomber, victim] = e.players;
  checker.role = 'sheriff';
  eyewitness.role = 'detective';
  framedGoose.role = 'goose';
  morphling.role = 'morphling';
  bomber.role = 'demolitionist';
  victim.role = 'goose';

  // 1. Eyewitness reporting a crime scene room must NOT be flagged as "报假路线" just because checker saw them in Dining Hall earlier!
  const tNow = 30000;
  checker.ai.sightings = [{ name: eyewitness.name, room: '红毯宴会厅', at: tNow - 10000 }];
  e.startMeeting(eyewitness, 'bell', '', '壁炉书房', tNow);
  e.meeting.transcript.push(
    { speakerId: eyewitness.id, speakerName: eyewitness.name, text: `我当面亲眼看见 ${bomber.name} 在「壁炉书房」张大嘴整只吞掉了 ${victim.name}！铁票出${bomber.name}。` },
    { speakerId: victim.id, speakerName: victim.name, text: `我警长，${bomber.name}报假路线，我在庄园厨房见过他！这轮出${bomber.name}。` }
  );
  assert.equal(
    detectTranscriptContradictions(checker, e, tNow + 500).length,
    0,
    'Crime eyewitness & sighting callouts must NEVER trigger false route-lie accusations'
  );

  // 2. If eyewitness saw TWO copies of framedGoose (spottedFakeOf) AND saw "framedGoose" (Morphling!) kill,
  //    they MUST warn of Morphling framing instead of shouting "铁票出framedGoose" or hard-voting framedGoose!
  eyewitness.ai.spottedFakeOf = new Set([framedGoose.name]);
  eyewitness.addClue(`当面亲眼看见 ${framedGoose.name} 在「月光后花园」一刀杀了 ${victim.name}！`, framedGoose.name, 115, tNow - 2000, true);
  const aliveOthers = e.players.filter((p) => p.alive && p.id !== eyewitness.id).map((p) => p.name);
  const deb = e.meetingBrain.runLocalDebate(eyewitness, e, aliveOthers);
  assert.ok(deb.speech.includes('变形鸭') && deb.speech.includes(`别投真${framedGoose.name}`), `Expected Morphling framing warning, got: ${deb.speech}`);
  const vote = e.meetingBrain.decideLocalVote(eyewitness, e, aliveOthers);
  assert.notEqual(vote, framedGoose.name, 'Eyewitness who spotted twins must NOT hard-vote the framed innocent');

  // 3. Bomber planting bomb sets both fleeBombUntil (7s) and fleeAfterKillUntil (7s)
  e.phase = 'roam';
  bomber.x = 1200;
  bomber.y = 710;
  victim.x = 1230;
  victim.y = 710;
  const tPlant = 1000 + (OPENING_KILL_LOCK_SEC + 3) * 1000;
  assert.equal(e.plantBomb(bomber, victim, tPlant), true);
  assert.equal(bomber.ai.fleeBombFromId, victim.id);
  assert.ok(bomber.ai.fleeBombUntil >= tPlant + 7000);
  assert.ok(bomber.ai.fleeAfterKillUntil >= tPlant + 7000);

  // 4. Hard eyewitness callout outweighs a culprit's empty counter-attack in Round-Table consensus!
  const e2 = new ManorGameEngine();
  e2.registerHuman('sid_acc', { name: '强证压反咬' });
  e2.startMatch('sid_acc', 1000);
  const [p1, p2, p3, p4] = e2.players;
  p1.role = 'goose';
  p2.role = 'pelican';
  p3.role = 'sheriff';
  p4.role = 'goose';
  e2.startMeeting(p1, 'bell', '', '玻璃花房', 30000);
  e2.meeting.transcript.push(
    { speakerId: p1.id, speakerName: p1.name, text: `我当面亲眼看见 ${p2.name} 在「玻璃花房」张大嘴整只吞掉了 ${p4.name}！铁票出${p2.name}。` },
    { speakerId: p2.id, speakerName: p2.name, text: `${p1.name}别乱泼脏水，我走幽暗地窖很干净，反手投${p1.name}。` }
  );
  const p3Others = e2.players.filter((p) => p.alive && p.id !== p3.id).map((p) => p.name);
  const p3Speech = e2.meetingBrain.runLocalDebate(p3, e2, p3Others);
  assert.ok(p3Speech.speech.includes(p2.name) && !p3Speech.speech.includes(`跟投${p1.name}`), `Sheriff should follow eyewitness hard proof on ${p2.name}, got: ${p3Speech.speech}`);

  // 5. Pelican tactical eat aborts when a witness is right beside target (never swallows in public!)
  const e3 = new ManorGameEngine();
  e3.registerHuman('sid_peli_safe', { name: '鹈鹕避目击' });
  e3.startMatch('sid_peli_safe', 1000);
  const [peli3, prey3, wit3] = e3.players;
  peli3.role = 'pelican';
  prey3.role = 'goose';
  wit3.role = 'goose';
  peli3.x = 1200;
  peli3.y = 710;
  prey3.x = 1230;
  prey3.y = 710;
  wit3.x = 1120;
  wit3.y = 710;
  const tSafe = 1000 + (OPENING_KILL_LOCK_SEC + 3) * 1000;
  peli3.ai.tactical = { action: 'pelican_eat', targetId: prey3.id, expiresAt: tSafe + 8000, source: 'local' };
  stepAIRoam(peli3, e3, 0.05, tSafe);
  assert.equal(prey3.swallowedBy, null, 'Pelican tactical eat must abort when witness is standing right there');
});

test('Killing Pelican frees belly victim without falsely triggering crowd stack-kill ("混刀"), and Round Table exposes armed Duck via Sheriff cross-check', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_peli_pop', { name: '刀鹈鹕救人' });
  e.startMatch('sid_peli_pop', 1000);
  const [duck, peli, victim, bystander, sheriff, goose] = e.players;
  duck.role = 'duck';
  peli.role = 'pelican';
  victim.role = 'goose';
  bystander.role = 'detective';
  sheriff.role = 'sheriff';
  goose.role = 'goose';

  // Pelican swallows victim out of sight, then Duck kills Pelican in front of bystander (Sheriff is away)
  peli.x = 1200;
  peli.y = 710;
  victim.x = 1220;
  victim.y = 710;
  duck.x = 2400;
  duck.y = 1700;
  bystander.x = 2400;
  bystander.y = 1700;
  sheriff.x = 2400;
  sheriff.y = 1700;
  goose.x = 2400;
  goose.y = 1700;
  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(e.pelicanSwallow(peli, victim, tEat), true);

  // Duck and bystander arrive at Pelican -> Duck kills Pelican -> victim pops out right on top of Pelican!
  duck.x = 1230;
  duck.y = 710;
  bystander.x = 1060;
  bystander.y = 710;
  assert.equal(e.tryKill(duck, peli, tEat + 500), true);
  assert.equal(victim.swallowedBy, null);

  // 1. Neither freed victim nor bystander may record a bogus "人群混刀" clue!
  assert.equal(victim.hardClues.some((c) => c.text.includes('人群混刀')), false, 'Freed belly victim must NEVER record 人群混刀');
  assert.equal(bystander.hardClues.some((c) => c.text.includes('人群混刀')), false, 'Bystander seeing belly pop-out must NEVER record 人群混刀');
  assert.ok(bystander.hardClues.some((c) => c.text.includes('刀死了鹈鹕') && c.text.includes(victim.name)), 'Bystander recognizes Pelican dead & victim rescued');

  // 2. At Round Table, freed victim & bystander clearly state Pelican rescue (NOT 混刀), and real Sheriff immediately deduces armed Duck!
  e.startMeeting(bystander, 'body', peli.name, '红毯宴会厅', tEat + 1500);
  const vicOthers = e.players.filter((p) => p.alive && p.id !== victim.id).map((p) => p.name);
  const vicSpeech = e.meetingBrain.runLocalDebate(victim, e, vicOthers);
  assert.ok(vicSpeech.speech.includes('鹈鹕') && vicSpeech.speech.includes('不是混刀') && vicSpeech.speech.includes(duck.name), `Victim speech should report Pelican rescue, got: ${vicSpeech.speech}`);

  const byOthers = e.players.filter((p) => p.alive && p.id !== bystander.id).map((p) => p.name);
  const bySpeech = e.meetingBrain.runLocalDebate(bystander, e, byOthers);
  assert.ok(bySpeech.speech.includes('鹈鹕') && bySpeech.speech.includes('不是混刀') && bySpeech.speech.includes(duck.name), `Bystander speech should report Pelican rescue, got: ${bySpeech.speech}`);

  // Once victim reports `duck` knifed Pelican, real Sheriff (who wasn't even there!) realizes `duck` has a knife -> MUST be Duck!
  e.meeting.transcript.push({ speakerId: victim.id, speakerName: victim.name, text: vicSpeech.speech });
  const shOthers = e.players.filter((p) => p.alive && p.id !== sheriff.id).map((p) => p.name);
  const shSpeech = e.meetingBrain.runLocalDebate(sheriff, e, shOthers);
  assert.ok(shSpeech.speech.includes('真警长') && shSpeech.speech.includes(duck.name), `Real Sheriff must expose armed Duck ${duck.name}, got: ${shSpeech.speech}`);
  assert.equal(e.meetingBrain.decideLocalVote(sheriff, e, shOthers), duck.name, 'Real Sheriff must vote out armed Duck who knifed Pelican');
});

test('LLM-connected intelligence upgrades: Pelican avoids public-eat #1 option, voting prompt includes Sheriff cross-check & twin warning, and Duck LLM guard blocks unexposed teammate friendly-fire', async t => {
  // 1. Pelican with witnesses present must NOT put witnessed pelican_eat as priority #1 option
  const e = new ManorGameEngine();
  e.registerHuman('sid_llm_iq', { name: '模型智商' });
  e.startMatch('sid_llm_iq', 1000);
  const [peli, prey, wit] = e.players;
  peli.role = 'pelican';
  prey.role = 'goose';
  wit.role = 'goose';
  peli.x = 1200;
  peli.y = 710;
  prey.x = 1240;
  prey.y = 710;
  wit.x = 1100;
  wit.y = 710;
  const tNow = 1000 + (OPENING_KILL_LOCK_SEC + 3) * 1000;
  const radar = buildSpatialRadar(peli, e, tNow);
  const opts = buildTacticalOptions(peli, e, radar, tNow);
  assert.notEqual(opts[0].action, 'pelican_eat', 'Pelican must NOT rank public witnessed eat as #1 option');

  // 2. LLM prompt includes Sheriff cross-check, table-wide twin alert, and own speech consistency reminder
  const { game, player } = openCoachMeeting();
  const [sheriff, duck1, duck2, goose] = game.players;
  sheriff.role = 'sheriff';
  duck1.role = 'duck';
  duck2.role = 'morphling';
  goose.role = 'goose';
  game.phase = 'vote';
  game.meeting.transcript.push(
    { speakerId: goose.id, speakerName: goose.name, text: `倒地的5号是鹈鹕！我刚被${duck1.name}刀死5号从肚子里救出来，而且我见过两个${goose.name}！` },
    { speakerId: sheriff.id, speakerName: sheriff.name, text: `我才是真警长！我投${duck1.name}。` }
  );
  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    capturedPrompt = body.messages.at(-1).content;
    // Simulate Duck LLM mistakenly trying to vote its own unexposed Duck teammate duck2!
    if (capturedPrompt.includes(`【我是谁】${duck1.name}`)) {
      return Response.json({ choices: [{ message: { content: `投票：${duck2.name}` } }] });
    }
    return Response.json({ choices: [{ message: { content: `理由清晰\n投票：${duck1.name}` } }] });
  });
  sheriff.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  duck1.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };

  const [shVote] = await game.meetingBrain.decideAllVotesParallel([sheriff], game);
  assert.equal(shVote.targetName, duck1.name);
  assert.ok(capturedPrompt.includes('警长交叉核实'), 'Sheriff voting prompt must highlight Pelican-killer cross-check');
  assert.ok(capturedPrompt.includes('我刚才的发言表态'), 'Voting prompt must remind model of its own declared speech');

  const [dkVote] = await game.meetingBrain.decideAllVotesParallel([duck1], game);
  assert.notEqual(dkVote.targetName, duck2.name, 'Duck LLM guard must block accidental friendly-fire on unexposed Duck mate');
});

test('Real-API audit fixes: Pelican/Duck remember their exact own victims in private Round-Table context, and doorway near-body sightings preserve actual body room', async t => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_self_mem', { name: '私密记忆' });
  e.startMatch('sid_self_mem', 1000);
  const [peli, eaten, otherVictim, duck, reporter, witness] = e.players;
  peli.role = 'pelican';
  eaten.role = 'duck';
  otherVictim.role = 'detective';
  duck.role = 'morphling';
  reporter.role = 'sheriff';
  witness.role = 'goose';

  // 1. Pelican swallows `eaten` in Chapel, then later reports `otherVictim`'s body in Garden -> Pelican's LLM prompt explicitly reminds Pelican it swallowed `eaten` (NOT `otherVictim`)!
  const t0 = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  Object.assign(peli, ROOM_ANCHORS['古堡礼拜堂']);
  Object.assign(eaten, { x: peli.x + 25, y: peli.y });
  assert.equal(e.pelicanSwallow(peli, eaten, t0), true);

  Object.assign(duck, ROOM_ANCHORS['月光后花园']);
  Object.assign(otherVictim, { x: duck.x + 25, y: duck.y });
  assert.equal(e.tryKill(duck, otherVictim, t0 + 500), true);

  // 2. Doorway near-body sighting: body in 玻璃花房, suspect stepped across into 庄园厨房 -> clue preserves actual body room 玻璃花房!
  e.bodies.push({
    id: 'b_door',
    victimId: 'fake_v',
    victimName: '9号',
    color: '#fff',
    x: 2050,
    y: 440,
    roomName: '玻璃花房'
  });
  witness.x = 1880;
  witness.y = 440;
  reporter.x = 1930;
  reporter.y = 440;
  witness.ai.lastScanAt = 0;
  updateWitnessLog(witness, e, t0 + 900);
  const bodyClue = witness.clues.find((c) => c.text.includes('9号'));
  assert.ok(bodyClue && bodyClue.text.includes('玻璃花房'), `Doorway near-body clue must cite actual body room 玻璃花房, got: ${bodyClue?.text}`);

  // Verify Pelican's Round-Table LLM prompt contains exact private swallow record for `eaten`, NOT `otherVictim`
  e.startMeeting(peli, 'body', otherVictim.name, '月光后花园', t0 + 1200);
  peli.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let peliPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    peliPrompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '心声：我吞的是2号不是3号\n发言：我在花园发现3号倒地，先听后置位报路线。' } }] });
  });
  await e.meetingBrain.generateSpeechStream(peli, e);
  assert.ok(peliPrompt.includes(`亲口吞掉了 ${eaten.name}`), `Pelican prompt must record exact swallowed victim ${eaten.name}`);
  assert.ok(peliPrompt.includes('我的本轮私密行动'), 'Private self-action section must appear for Pelican');
});

test('Real-API round-2 audit fixes: uninspected Detective prompt bans fake blood-checks, passive victim mentions never trigger false silencedAlerts, and Sheriff catches natural Pelican-kill & fake-claim wording', async t => {
  const { game, player } = openCoachMeeting();
  const [det, sheriff, duck, victim, goose] = game.players;
  det.role = 'detective';
  sheriff.role = 'sheriff';
  duck.role = 'duck';
  victim.role = 'canadian';
  goose.role = 'goose';
  det.inspectedThisRound = false;

  // 1. Uninspected Detective prompt explicitly tells LLM it has NOT inspected anyone and forbids inventing blood-checks!
  det.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let detPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    detPrompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '心声：本轮没来得及验人\n发言：我这轮还没来得及验人，先听后置位报路线。' } }] });
  });
  await game.meetingBrain.generateSpeechStream(det, game);
  assert.ok(detPrompt.includes('尚未查验任何人') && detPrompt.includes('严禁编造'), 'Uninspected Detective must get explicit anti-hallucination warning');

  // 2. Passive-voice sentence "4号被吞蹦出属实" must NEVER record 4号 as a hardAccusation or fire a bogus silencedAlert!
  game.meeting.round = 1;
  game.meeting.transcript = [
    { speakerId: goose.id, speakerName: goose.name, text: `${victim.name}被吞蹦出属实，${duck.name}刀的是鹈鹕不算混刀。先听${victim.name}补路线。` }
  ];
  recordRoundMemory(game, { ejected: false, title: '多数弃票' });
  const r1Hard = game.meetingHistory.at(-1).hardAccusations;
  assert.equal(r1Hard.some((a) => a.target === victim.name), false, `Passive victim ${victim.name} must NEVER be logged as hardAccusation`);

  // 3. Natural LLM wording "6号是鹈鹕，吞了我，3号在观象台刀了6号把我救出来" + fake Sheriff claim "我警长" BOTH alert real Sheriff!
  game.meeting.round = 2;
  game.meeting.transcript = [
    { speakerId: victim.id, speakerName: victim.name, text: `6号是鹈鹕，吞了我，${duck.name}在观象台刀了6号把我救出来。${duck.name}带刀，请说清是不是警长。` },
    { speakerId: duck.id, speakerName: duck.name, text: `我警长，刚才是我刀鹈鹕救人的。` }
  ];
  sheriff.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let shPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    shPrompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: `心声：我是真警长\n发言：我才是真警长！投${duck.name}！` } }] });
  });
  await game.meetingBrain.generateSpeechStream(sheriff, game);
  assert.ok(shPrompt.includes('警长交叉核实') && shPrompt.includes(duck.name), 'Sheriff prompt must catch natural Pelican-killer phrasing');
  assert.ok(shPrompt.includes('警长抓假跳') && shPrompt.includes(duck.name), 'Sheriff prompt must catch fake Sheriff claim');
  const shOthers = game.players.filter((p) => p.alive && p.id !== sheriff.id).map((p) => p.name);
  assert.equal(game.meetingBrain.decideLocalVote(sheriff, game, shOthers), duck.name);
});

test('Real-API round-3 audit fixes: LLM Pelican aborts eat if witnesses walk in before arrival, and latecomers 2s after vent close do not get phantom vent catches', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_r3', { name: '第三轮审计' });
  e.startMatch('sid_r3', 1000);
  const [peli, prey, wit, duck, latecomer] = e.players;
  peli.role = 'pelican';
  prey.role = 'goose';
  wit.role = 'goose';
  duck.role = 'duck';
  latecomer.role = 'sheriff';

  // 1. Even LLM-sourced pelican_eat aborts cleanly if a witness walked into vision right before arrival
  const tNow = 1000 + (OPENING_KILL_LOCK_SEC + 3) * 1000;
  peli.x = 1200;
  peli.y = 710;
  prey.x = 1230;
  prey.y = 710;
  wit.x = 1100;
  wit.y = 710;
  peli.ai.tactical = { action: 'pelican_eat', targetId: prey.id, expiresAt: tNow + 8000, source: 'llm', fromWhisper: false };
  stepAIRoam(peli, e, 0.05, tNow);
  assert.equal(prey.swallowedBy, null, 'LLM pelican_eat must abort when witness enters sight before swallow');

  // 2. Latecomer arriving 2s after a Duck finished venting must NOT receive a phantom "亲眼看见钻地下密道" clue!
  duck.x = 2400;
  duck.y = 1400;
  duck.lastVentedAt = tNow - 2000;
  latecomer.x = 2320;
  latecomer.y = 1400;
  latecomer.ai.lastScanAt = 0;
  updateWitnessLog(latecomer, e, tNow);
  assert.equal(
    latecomer.clues.some((c) => c.text.includes('钻地下密道')),
    false,
    'Arriving 2s after vent closed must NOT trigger a phantom vent catch'
  );
});

test('Real-API round-4 audit fixes: seeing a dead seat vent flags Morphling disguise (and strips dead-seat vote calls), and Pelican self-confession guard blocks accidental "在我肚子里" leak', async t => {
  const { game } = openCoachMeeting();
  const [det, deadSeat, peli, goose] = game.players;
  det.role = 'detective';
  deadSeat.role = 'sheriff';
  deadSeat.alive = false;
  peli.role = 'pelican';
  goose.role = 'goose';

  // 1. Detective saw a morphed Duck wearing now-dead `deadSeat`'s face vent -> prompt MUST flag Morphling disguise instead of raw "铁狼实锤", and sanitizeDeadRouteRequests strips "先出2号"!
  det.addClue(`当面亲眼看见 ${deadSeat.name} 在「庄园厨房」钻了地下密道（100%铁狼实锤！）`, deadSeat.name, 105, 19000, true);
  det.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let detPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    detPrompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({
      choices: [{ message: { content: `心声：坏了\n发言：${deadSeat.name}在厨房钻密道，先出${deadSeat.name}。` } }]
    });
  });
  const detRes = await game.meetingBrain.generateSpeechStream(det, game);
  assert.ok(detPrompt.includes('死人现身＝变形鸭顶包'), 'Prompt must teach Detective that seeing a dead player vent means Morphling disguise');
  assert.equal(detRes.speech.includes(`先出${deadSeat.name}`), false, `Dead-seat vote call must be stripped: ${detRes.speech}`);

  // 2. Pelican LLM accidentally blurting "6号在我肚子里" in public speech is safely intercepted!
  peli.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: `心声：藏好身份\n发言：6号在我肚子里，谁落单我盯谁。` } }]
    })
  );
  const peliRes = await game.meetingBrain.generateSpeechStream(peli, game);
  assert.equal(peliRes.speech.includes('在我肚子里'), false, `Pelican self-confession must be blocked: ${peliRes.speech}`);
  assert.equal(peliRes.speech.includes('谁落单我盯谁'), false, `Pelican predator slip must be blocked: ${peliRes.speech}`);
});

test('Model list fetcher, thinking-effort probe/params (DeepSeek low thinking + token headroom), and Pelican disguise meetingSummary work cleanly', async t => {
  // 1. fetchLlmModels fetches /models and strips Bearer prefix
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const href = String(url);
    assert.equal(options.headers.Authorization, 'Bearer tok');
    if (href.endsWith('/models')) {
      return Response.json({ data: [{ id: 'deepseek-reasoner' }, { id: 'deepseek-flash' }, { id: 'deepseek-chat' }] });
    }
    const body = JSON.parse(options.body);
    assert.equal(body.thinking?.type, 'enabled');
    assert.equal(body.reasoning_effort, 'low');
    assert.equal(body.temperature, undefined, 'DeepSeek thinking mode must omit temperature');
    assert.ok(body.max_tokens >= 600, `Low thinking must include reasoning token headroom, got ${body.max_tokens}`);
    if (body.stream) {
      return new Response('data: {"choices":[{"delta":{"reasoning_content":"先分析"}}]}\n\ndata: {"choices":[{"delta":{"content":"好"}}]}\n\ndata: [DONE]\n\n');
    }
    return Response.json({ choices: [{ message: { content: '45', reasoning_content: '17+28=45' } }] });
  });

  const cfg = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'Bearer tok', thinkingEffort: 'low' };
  const list = await fetchLlmModels(cfg);
  assert.equal(list.ok, true);
  assert.deepEqual(list.models.map((m) => m.id), ['deepseek-chat', 'deepseek-flash', 'deepseek-reasoner']);

  const probe = await detectThinkingSupport(cfg);
  assert.equal(probe.ok, true);
  assert.equal(probe.supported, true);
  assert.equal(probe.observedReasoning, true);
  assert.equal(probe.recommended, 'low');

  const streamed = await streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { maxTokens: 120 });
  assert.equal(streamed.content, '好', 'Streaming must output only final content and keep reasoning_content hidden');

  // 2. Pelican Round-Table prompt receives disguise meetingSummary (NOT roam "专找落单者")
  const { game } = openCoachMeeting();
  const peli = game.players[0];
  peli.role = 'pelican';
  initRoundPlaybook(peli, game);
  peli.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let peliPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_u, opts) => {
    peliPrompt = JSON.parse(opts.body).messages.at(-1).content;
    return Response.json({ choices: [{ message: { content: '心声：装好人\n发言：我路线正常，先听后置位。' } }] });
  });
  await game.meetingBrain.generateSpeechStream(peli, game);
  assert.ok(peliPrompt.includes('圆桌伪装成普通好人'), 'Pelican meeting prompt must use disguise meetingSummary');
  assert.equal(peliPrompt.includes('专找落单者整只吞进肚子'), false, 'Pelican meeting prompt must NOT inject roam hunt wording');
});

test('High-thinking audit fixes: Bomber planting marks bloody hands, Duck avoids fresh crime room, 2-Duck team sync + 90%-truth alibi appear in prompt, Sheriff Pelican kill never triggers false Morphling dead-face alert, and 85-char speech is not chopped', async t => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_iq80', { name: '狼队提智' });
  e.totalPlayers = 8;
  e.duckCount = 2;
  e.startMatch('sid_iq80', 1000);
  const [duck1, duck2, sheriff, det, peli, goose1, goose2, dodo] = e.players;
  duck1.role = 'duck';
  duck2.role = 'demolitionist';
  sheriff.role = 'sheriff';
  det.role = 'detective';
  peli.role = 'pelican';
  goose1.role = 'goose';
  goose2.role = 'goose';
  dodo.role = 'dodo';

  // 1. Bomber planting a bomb sets killedThisRound = true so Detective detects bloody hands!
  const t0 = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  Object.assign(duck2, ROOM_ANCHORS['庄园厨房']);
  Object.assign(goose1, { x: duck2.x + 25, y: duck2.y });
  Object.assign(det, { x: duck2.x + 60, y: duck2.y });
  assert.equal(e.plantBomb(duck2, goose1, t0), true);
  assert.equal(duck2.killedThisRound, true, 'Planting bomb must mark Bomber bloody for Detective');
  const insp = e.inspectPlayer(det, duck2, t0 + 100);
  assert.equal(insp.hasBlood, true, 'Detective inspecting Bomber after plant must detect blood');
  assert.equal(duck2.ai.avoidRoom?.roomName, '庄园厨房', 'Bomber sets avoidRoom on fresh crime scene');

  // 2. Sheriff sees Pelican swallow goose2 and shoots Pelican -> Sheriff must NOT get bogus "死人现身＝变形鸭顶包" alert!
  Object.assign(peli, ROOM_ANCHORS['幽暗地窖']);
  Object.assign(goose2, { x: peli.x + 20, y: peli.y });
  Object.assign(sheriff, { x: peli.x - 80, y: peli.y });
  assert.equal(e.pelicanSwallow(peli, goose2, t0 + 200), true);
  Object.assign(sheriff, { x: peli.x + 25, y: peli.y });
  assert.equal(e.tryKill(sheriff, peli, t0 + 400), true);

  // 3. Round-Table prompt checks: Sheriff gets NO bogus dead-face Morphling alert; Duck2 gets 90%-truth witnessed rooms + 2-Duck team sync; 85-char speech preserved!
  e.startMeeting(sheriff, 'body', peli.name, '幽暗地窖', t0 + 1000);
  duck2.ai.sightings = [{ name: goose1.name, room: '庄园厨房', at: Date.now() - 3000 }];
  e.meeting.transcript.push({ speakerId: duck1.id, speakerName: duck1.name, text: `我在肖像画廊做任务，${goose1.name}动线最可疑，这轮我投${goose1.name}。` });

  const prompts = {};
  const longSpeech = '我在红毯宴会厅和庄园厨房都见过活人，4号路线明显有断层而且刚和被害者分开，大家顺着这个矛盾盘清再定票，这轮我投6号。';
  t.mock.method(globalThis, 'fetch', async (_u, opts) => {
    const p = JSON.parse(opts.body).messages.at(-1).content;
    if (p.includes(`【我是谁】${sheriff.name}`)) prompts.sheriff = p;
    if (p.includes(`【我是谁】${duck2.name}`)) prompts.duck2 = p;
    return Response.json({ choices: [{ message: { content: `心声：顺着队友节奏推进\n发言：${longSpeech}` } }] });
  });
  sheriff.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  duck2.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };

  await e.meetingBrain.generateSpeechStream(sheriff, e);
  const dkRes = await e.meetingBrain.generateSpeechStream(duck2, e);
  assert.equal(prompts.sheriff.includes('死人现身＝变形鸭顶包'), false, 'Sheriff killing Pelican must NOT trigger bogus Morphling dead-face alert');
  assert.ok(prompts.duck2.includes('坏鸭九真一假圆谎铁律') && prompts.duck2.includes('庄园厨房'), 'Duck prompt must list rooms where living Geese saw it');
  assert.ok(prompts.duck2.includes('双狼协同作战') && prompts.duck2.includes(duck1.name), '2-Duck prompt must sync teammate speech & target');
  assert.equal(dkRes.speech, longSpeech, 'Substantive ~58-90 char reasoned speech must NOT be truncated prematurely');
});

test('Locked-door detour pathfinding avoids closed iron bars, and nearby bystanders/teammates flee armed ticking bombs', () => {
  // 1. findPath2D with `door_lib` closed detours around the locked Library<->Dining doorway instead of walking straight through it!
  const doorLib = DOORS.find((d) => d.id === 'door_lib');
  assert.ok(doorLib, 'door_lib exists');
  const openPath = findPath2D(1290, 320, 1290, 620, []);
  const detourPath = findPath2D(1290, 320, 1290, 620, [doorLib]);
  assert.ok(detourPath.length >= 2, `Detour path around locked door_lib must route via alternate room, got ${detourPath.length} pts`);
  for (let i = 0; i < detourPath.length; i++) {
    const a = i === 0 ? { x: 1290, y: 320 } : detourPath[i - 1];
    const b = detourPath[i];
    assert.equal(
      isSegmentClear(a.x, a.y, b.x, b.y, PLAYER_RADIUS * 0.45, true, [doorLib]),
      true,
      'No detour path segment may cross the locked door!'
    );
  }
  assert.ok(openPath.length <= detourPath.length);

  // 2. Nearby bystander (<= 280px, clear sight) hearing an armed ticking bomb panics and flees away instead of standing still!
  const e = new ManorGameEngine();
  e.registerHuman('sid_bmb_run', { name: '躲炸弹' });
  e.startMatch('sid_bmb_run', 1000);
  const [demo, carrier, bystander] = e.players;
  demo.role = 'demolitionist';
  carrier.role = 'goose';
  bystander.role = 'goose';
  const t0 = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  const garden = ROOM_ANCHORS['月光后花园'];
  demo.x = garden.x - 100;
  demo.y = garden.y;
  carrier.x = garden.x - 70;
  carrier.y = garden.y;
  bystander.x = garden.x + 120;
  bystander.y = garden.y;
  assert.equal(e.plantBomb(demo, carrier, t0), true);
  e.stepBombs(t0 + 2000); // Bomb arms!
  const dBefore = dist2D(bystander.x, bystander.y, carrier.x, carrier.y);
  for (let i = 0; i < 12; i++) {
    stepAIRoam(bystander, e, 0.05, t0 + 2050 + i * 50);
  }
  const dAfter = dist2D(bystander.x, bystander.y, carrier.x, carrier.y);
  assert.ok(dAfter > dBefore + 40, `Nearby bystander must flee armed ticking bomb (${Math.round(dBefore)} -> ${Math.round(dAfter)})`);
  assert.ok(bystander.statusText.includes('炸弹') || bystander.bubbleText.includes('炸弹'), 'Bystander shows panic reaction to ticking bomb');
});

test('Two companions walking in together to discover a corpse record mutual co-discovery instead of accusing each other of standing over the body', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_codisc', { name: '同见尸体' });
  e.startMatch('sid_codisc', 1000);
  const [p1, p3, victim, killer] = e.players;
  p1.role = 'goose';
  p3.role = 'sheriff';
  victim.role = 'goose';
  victim.alive = false;
  killer.role = 'duck';

  const garden = ROOM_ANCHORS['月光后花园'];
  e.bodies.push({
    id: 'body_co_1',
    victimId: victim.id,
    victimName: victim.name,
    color: victim.color,
    x: garden.x,
    y: garden.y,
    roomName: '月光后花园'
  });

  // p1 and p3 walk side-by-side from 300px away into 150px of the corpse -> co-discovery, NOT mutual "+40 standing over corpse"!
  p1.x = garden.x - 320;
  p1.y = garden.y;
  p3.x = garden.x - 280;
  p3.y = garden.y;
  killer.x = 2400;
  killer.y = 200;
  p1.ai.lastScanAt = 0;
  p3.ai.lastScanAt = 0;
  updateWitnessLog(p1, e, 25000);
  updateWitnessLog(p3, e, 25000);

  // Move both together up to the body
  p1.x = garden.x - 160;
  p3.x = garden.x - 130;
  p1.ai.lastScanAt = 0;
  p3.ai.lastScanAt = 0;
  updateWitnessLog(p1, e, 26000);
  updateWitnessLog(p3, e, 26000);

  assert.ok(p1.clues.some((c) => c.text.includes('共同发现') && c.target === p3.name), 'p1 must recognize p3 arrived together');
  assert.ok(p3.clues.some((c) => c.text.includes('共同发现') && c.target === p1.name), 'p3 must recognize p1 arrived together');
  assert.equal(p1.clues.some((c) => c.text.includes('倒地现场旁边') && c.target === p3.name), false, 'p1 must NOT accuse co-discoverer p3');
  assert.ok((p1.suspectScores.get(p3.name) || 0) <= 0, 'Co-discoverer p3 must NOT gain +40 suspicion');

  // By contrast, someone ALREADY standing over the corpse (even an ex-buddy from earlier in the round!) IS still flagged suspicious!
  p1.ai.coTravelCounts.set(killer.name, 4);
  killer.x = garden.x + 60;
  killer.y = garden.y;
  p1.ai.lastScanAt = 0;
  updateWitnessLog(p1, e, 27000);
  assert.ok(p1.clues.some((c) => c.text.includes('倒地现场旁边') && c.target === killer.name), 'Ex-buddy already hovering over body must still be flagged');

  // Also verify reportBody immediately records co-discovery even if it fires between 950ms witness scans!
  const e2 = new ManorGameEngine();
  e2.registerHuman('sid_codisc2', { name: '快报同见' });
  e2.startMatch('sid_codisc2', 1000);
  const [a1, a3, v2] = e2.players;
  a1.role = 'goose';
  a3.role = 'goose';
  v2.alive = false;
  const body2 = {
    id: 'body_co_2',
    victimId: v2.id,
    victimName: v2.name,
    color: v2.color,
    x: garden.x,
    y: garden.y,
    roomName: '月光后花园'
  };
  e2.bodies.push(body2);
  a1.x = garden.x - 280;
  a1.y = garden.y;
  a3.x = garden.x - 240;
  a3.y = garden.y;
  a1.ai.lastScanAt = 0;
  a3.ai.lastScanAt = 0;
  updateWitnessLog(a1, e2, 30000);
  updateWitnessLog(a3, e2, 30000);
  // Jump to report range 400ms later (before next 950ms scan!) and report immediately
  a1.x = garden.x - 160;
  a3.x = garden.x - 120;
  assert.equal(e2.reportBody(a3, body2, 30400), true);
  assert.ok(a1.clues.some((c) => c.text.includes('共同发现') && c.target === a3.name), 'a1 gets co-discovery on immediate report');
  assert.ok(a3.clues.some((c) => c.text.includes('共同发现') && c.target === a1.name), 'a3 gets co-discovery on immediate report');
});

test('Playtest round-5 fixes: thinking empty-content auto-retry, twin clause no false accusation, dead Morphling reveal accuracy, Round-2 twin reset, and Detective uninspected preference', async (t) => {
  // 1. Thinking mode returning empty content (token starvation) automatically retries once with thinking disabled!
  let fetchCalls = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    fetchCalls++;
    const body = JSON.parse(options.body);
    if (fetchCalls === 1) {
      assert.equal(body.reasoning_effort, 'medium');
      assert.ok(body.max_tokens >= 2800, `Medium thinking must have generous headroom, got ${body.max_tokens}`);
      return new Response('data: {"choices":[{"delta":{"reasoning_content":"长思考把预算用完"}}]}\n\ndata: [DONE]\n\n');
    }
    assert.equal(body.thinking?.type, 'disabled', 'Auto-retry must switch to fast non-thinking completion');
    return new Response('data: {"choices":[{"delta":{"content":"心声：抓到漏洞\\n发言：我走图书馆，5号动线对不上，投5号。"}}]}\n\ndata: [DONE]\n\n');
  });
  const res = await streamChatCompletion(
    { enabled: true, apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinkingEffort: 'medium' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 240, timeoutMs: 8000 }
  );
  assert.equal(fetchCalls, 2);
  assert.ok(res.content.includes('投5号'), 'Auto-retry recovers real LLM content instead of blank fallback');

  // 2. Twin defense ("亲眼看见两个1号...1号不是凶手，先别投1号") must NEVER accuse 1号!
  const hits = extractAccusedTargets(
    '我在古典图书馆亲眼看见两个1号，其中一个当场现出真身，是变形鸭顶脸嫁祸。1号跟我一起赶到3号尸体旁，不是凶手，全场先别投1号。',
    ['1号', '4号']
  );
  assert.equal(hits.has('1号'), false, 'Seeing two copies of 1号 and defending 1号 must NOT mark 1号 as accused');

  // 3. Sheriff killing a revealed Morphling records private kill, does NOT trigger "变形鸭顶着3号的脸", and Round-2 clears Round-1 twin alert!
  const e = new ManorGameEngine();
  e.registerHuman('sid_r5', { name: '五轮修复' });
  e.startMatch('sid_r5', 1000);
  const [g1, sheriff, morph, det, other1, other2] = e.players;
  g1.role = 'goose';
  sheriff.role = 'sheriff';
  morph.role = 'morphling';
  det.role = 'detective';
  other1.role = 'goose';
  other2.role = 'duck';
  const lib = ROOM_ANCHORS['古典图书馆'];
  g1.x = lib.x - 40; g1.y = lib.y;
  sheriff.x = lib.x; sheriff.y = lib.y;
  morph.x = lib.x + 40; morph.y = lib.y;
  sheriff.addClue(`🚨 在「古典图书馆」同屏亲眼看见两个【${g1.name}】！场上确定有变形鸭冒充${g1.name}，别盲投${g1.name}！`, null, 0, 22000, true);
  sheriff.addClue(`亲眼看见 伪装成 ${g1.name} 的人在「古典图书馆」当面解除变身现出真身 ${morph.name}（100%铁变形鸭实锤！）`, morph.name, 120, 22100, true);
  assert.equal(e.tryKill(sheriff, morph, 22200), true);
  assert.ok(sheriff.hardClues.some((c) => c.text.includes('当面拔刀正法了') && c.text.includes(morph.name)));
  e.startMeeting(sheriff, 'body', morph.name, '古典图书馆', 22300);
  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: '心声：已除掉变形鸭\n发言：我警长已经刀掉变形鸭3号。' } }] });
  });
  sheriff.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(sheriff, e);
  assert.equal(capturedPrompt.includes(`顶着${morph.name}的脸`), false, 'Revealed dead Morphling must NOT be framed as someone else wearing its face');

  // Round-2 roam resume must clear Round-1 twin alerts from hardClues
  e.phase = 'eject';
  e.ejectResult = { ejected: null };
  e.phaseEndsAt = 30000;
  e.step(0.05, 30050);
  assert.equal(e.phase, 'roam');
  assert.equal(sheriff.hardClues.some((c) => c.text.includes('同屏亲眼看见两个')), false, 'Round 2 must clear stale Round-1 twin alerts');

  // 4. Detective prefers inspecting an uninspected player over re-inspecting an already-cleared seat!
  const garden = ROOM_ANCHORS['月光后花园'];
  det.x = garden.x; det.y = garden.y;
  other1.x = garden.x + 70; other1.y = garden.y;
  other2.x = garden.x + 85; other2.y = garden.y;
  e.roamStartedAt = 30000;
  det.lastInspectAt = 0;
  det.inspectedThisRound = false;
  assert.ok(e.inspectPlayer(det, other1, 50000).ok);
  assert.ok(det.ai.inspectedIds.has(other1.id));
  // Next round: reset round flags, give other1 & other2 equal score (0), Detective should inspect uninspected other2!
  det.inspectedThisRound = false;
  det.lastInspectAt = 0;
  det.suspectScores.set(other1.name, 0);
  det.suspectScores.set(other2.name, 0);
  e.roamStartedAt = 60000;
  stepAIRoam(det, e, 0.05, 90000);
  assert.ok(det.ai.inspectedIds.has(other2.id), 'Detective should inspect uninspected player instead of re-checking already inspected seat');
});

test('Twin sighting reaction: Sheriff locks onto newcomer imposter when already walking with real seat, stalks indistinguishable twins, and never says "co-discovered own kill"', async (t) => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_twinreact', { name: '双人反应' });
  e.startMatch('sid_twinreact', 1000);
  const [real1, sheriff, morph, bystander] = e.players;
  real1.role = 'goose';
  sheriff.role = 'sheriff';
  morph.role = 'morphling';
  bystander.role = 'goose';
  e.players[4].role = 'duck';
  e.players[5].role = 'goose';
  e.players.slice(4).forEach((p) => { p.x = 2400; p.y = 200; });

  const lib = ROOM_ANCHORS['古典图书馆'];
  // Tick 1: Sheriff is already walking with real1 in Library (morph not visible yet)
  real1.x = lib.x - 40; real1.y = lib.y;
  sheriff.x = lib.x; sheriff.y = lib.y;
  morph.x = 2400; morph.y = 200;
  bystander.x = 2400; bystander.y = 200;
  e.roamStartedAt = 1000;
  sheriff.lastKillAt = 0;
  sheriff.ai.lastScanAt = 0;
  updateWitnessLog(sheriff, e, 25000);

  // Tick 2: Morph disguised as real1 suddenly appears in Library right next to them!
  morph.morph = { name: real1.name, color: real1.color, hat: real1.hat, expiresAt: 40000 };
  morph.x = lib.x + 80; morph.y = lib.y;
  sheriff.ai.lastScanAt = 0;
  updateWitnessLog(sheriff, e, 26000);

  assert.equal(sheriff.ai.tactical.action, 'strike', 'Sheriff already walking with real1 must immediately lock strike onto newcomer imposter');
  assert.equal(sheriff.ai.tactical.targetId, morph.id, 'Strike target must be the imposter morphling, NOT real1');

  // Tick 3: Indistinguishable fresh twin sighting -> bystander flees, fresh Sheriff stalks at standoff!
  bystander.x = lib.x + 20; bystander.y = lib.y + 40;
  bystander.ai.lastScanAt = 0;
  updateWitnessLog(bystander, e, 26100);
  assert.equal(bystander.ai.tactical.action, 'avoid', 'Unarmed bystander seeing two identical seats must back away');

  // Tick 4: Sheriff kills revealed morph in front of real1 and reports body -> NEVER gets fake "co-discovered own kill"!
  morph.morph = null;
  sheriff.addClue(`亲眼看见 伪装成 ${real1.name} 的人在「古典图书馆」当面解除变身现出真身 ${morph.name}（100%铁变形鸭实锤！）`, morph.name, 120, 26200, true);
  assert.equal(e.tryKill(sheriff, morph, 26300), true);
  const body = e.bodies.find((b) => b.victimId === morph.id);
  assert.equal(body.killerId, sheriff.id);
  sheriff.ai.lastScanAt = 0;
  updateWitnessLog(sheriff, e, 26400);
  assert.equal(sheriff.clues.some((c) => c.text.includes('共同发现')), false, 'Sheriff must NOT claim co-discovering their own kill');
  assert.equal(e.reportBody(sheriff, body, 26500), true);
  assert.equal(sheriff.clues.some((c) => c.text.includes('共同发现')), false, 'reportBody must NOT add co-discovery for the killer');

  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: '心声：已正法变形鸭\n发言：我警长当场刀掉了现原形的3号，真1号清白。' } }] });
  });
  sheriff.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(sheriff, e);
  assert.ok(capturedPrompt.includes('当面拔刀正法了'), 'Sheriff prompt includes public-usable kill record (not hidden in privateSelfActions)');
  assert.ok(capturedPrompt.includes('分身案已破'), 'Sheriff prompt explicitly states the Morphling wearing 1号 face is already revealed & dead');
});

test('Mutual follow deadlock breaks cleanly so partners walk together instead of freezing face-to-face, and roam banter uses instant non-thinking replies', async (t) => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_mutf', { name: '破除互跟' });
  e.startMatch('sid_mutf', 1000);
  const [p1, p2] = e.players;
  p1.role = 'goose';
  p2.role = 'sheriff';
  const garden = ROOM_ANCHORS['月光后花园'];
  p1.x = garden.x - 20; p1.y = garden.y;
  p2.x = garden.x + 20; p2.y = garden.y;
  e.players.slice(2).forEach((p) => { p.x = 2400; p.y = 200; });

  const t0 = 25000;
  e.roamStartedAt = 1000;
  // Simulate mutual follow (both trying to follow each other at 40px distance!)
  p1.ai.tactical = { action: 'follow', targetId: p2.id, expiresAt: t0 + 15000, busy: false, lastAskedAt: t0 };
  p2.ai.tactical = { action: 'follow', targetId: p1.id, expiresAt: t0 + 15000, busy: false, lastAskedAt: t0 };
  p1.ai.nextTaskAt = 0;
  p2.ai.nextTaskAt = 0;

  const p1Start = { x: p1.x, y: p1.y };
  const p2Start = { x: p2.x, y: p2.y };
  for (let i = 0; i < 20; i++) {
    stepAIRoam(p1, e, 0.05, t0 + i * 50);
    stepAIRoam(p2, e, 0.05, t0 + i * 50);
  }
  const moved1 = dist2D(p1Start.x, p1Start.y, p1.x, p1.y);
  const moved2 = dist2D(p2Start.x, p2Start.y, p2.x, p2.y);
  assert.ok(Math.max(moved1, moved2) > 40, `Mutual follow must break deadlock so leader moves (moved1=${Math.round(moved1)}, moved2=${Math.round(moved2)})`);
  assert.equal(
    p1.ai.tactical.action === 'follow' && p2.ai.tactical.action === 'follow',
    false,
    'At least one seat must drop follow to lead'
  );

  // Verify roam banter switches thinking off even when player has thinkingEffort='medium'
  let capturedBody = null;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedBody = JSON.parse(options.body);
    return Response.json({ choices: [{ message: { content: '1|2号一起去图书馆？' } }] });
  });
  p1.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', thinkingEffort: 'medium' };
  p1.ai.lastChatAt = 0;
  p1.ai.chattedWithAt = new Map();
  p2.ai.lastChatAt = 0;
  p2.ai.chattedWithAt = new Map();
  stepAIRoamChat(p1, e, t0 + 3000);
  await new Promise((r) => setTimeout(r, 25));
  assert.ok(capturedBody, 'Roam banter request should fire');
  assert.equal(capturedBody.thinking?.type, 'disabled', 'Roam banter must disable deep thinking so companions speak promptly');

  // Verify startMeeting flushes final room into roomHistory even when reporting before the 950ms scan ticks!
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  p1.x = kitchen.x; p1.y = kitchen.y;
  p1.ai.roomHistory = ['红毯宴会厅', '雪茄会客厅'];
  e.startMeeting(p1, 'body', e.players[2].name, '庄园厨房', t0 + 4000);
  assert.equal(p1.ai.roomHistory.at(-1), '庄园厨房', 'Reporter final room must be flushed into roomHistory on meeting start');
});

test('Proactive deception & anti-lie counterplay: Duck fake-Detective bluff + mate anti-collision, real Detective counter-claim, table role-clash skepticism, and roam fake-rumor option', async (t) => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_bluff', { name: '诈术博弈' });
  e.totalPlayers = 6;
  e.startMatch('sid_bluff', 1000);
  const [duck1, duck2, det, g1, g2, deadVictim] = e.players;
  duck1.role = 'duck';
  duck2.role = 'demolitionist';
  det.role = 'detective';
  g1.role = 'goose';
  g2.role = 'sheriff';
  deadVictim.role = 'goose';
  deadVictim.alive = false;

  // 1. Coordinated deception playbooks: even across 20 rolls, two Duck mates NEVER both pick fake_detective
  for (let i = 0; i < 20; i++) {
    duck1.ai.playbook = null;
    duck2.ai.playbook = null;
    initRoundPlaybook(duck1, e);
    initRoundPlaybook(duck2, e);
    assert.equal(
      duck1.ai.playbook.deceptionStyle === 'fake_detective' && duck2.ai.playbook.deceptionStyle === 'fake_detective',
      false,
      'Two Duck mates must never collide on fake_detective'
    );
  }

  // 2. Roam chat options for Duck include planting fake suspicion on a non-Duck, NEVER on Duck mate!
  const roamOpts = buildRoamInteractionOptions(duck1, g1, '庄园厨房', e, 25000);
  const rumorOpt = roamOpts.find((o) => o.intent === 'warn_suspect');
  assert.ok(rumorOpt, 'Duck roam menu should include fake-rumor planting option');
  assert.equal(rumorOpt.label.includes(duck2.name), false, 'Duck must never plant fake suspicion on its Duck teammate');

  // 3. Duck1 with fake_detective gets proactive bluff brief in Round-Table prompt
  duck1.ai.playbook.deceptionStyle = 'fake_detective';
  duck1.ai.sightings = [{ name: g1.name, room: '庄园厨房', at: Date.now() - 2000 }];
  e.startMeeting(duck1, 'body', deadVictim.name, '庄园厨房', 26000);
  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: `心声：悍跳侦探抗推${g1.name}\n发言：我侦探，刚在厨房验了${g1.name}带血手印，这轮出${g1.name}！` } }] });
  });
  duck1.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(duck1, e);
  assert.ok(capturedPrompt.includes('尚未有活人跳侦探'), 'Duck receives objective Detective vacancy fact without scripted bluff railroading');

  // 4. After Duck1 fake-claims Detective in transcript:
  //    (a) Duck2 is told NOT to collide on Detective and to back Duck1
  //    (b) Real Detective detects fake claim, counter-claims in speech, and iron-votes Duck1
  e.meeting.transcript.push({
    speakerId: duck1.id,
    speakerName: duck1.name,
    text: `我侦探，刚在庄园厨房验了${g1.name}身上带血手印，这轮直接出${g1.name}！`,
    at: 26500
  });
  duck2.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(duck2, e);
  assert.ok(capturedPrompt.includes('勿与其抢跳撞车'), 'Duck mate is warned not to collide with teammate Detective claim');

  const aliveForDet = e.players.filter((p) => p.alive && p.id !== det.id).map((p) => p.name);
  const detDebate = e.meetingBrain.runLocalDebate(det, e, aliveForDet);
  assert.ok(detDebate.speech.includes('我才是真侦探') && detDebate.speech.includes(duck1.name), 'Real Detective immediately counter-claims fake Detective');
  assert.equal(e.meetingBrain.decideLocalVote(det, e, aliveForDet), duck1.name, 'Real Detective iron-votes fake Detective');

  det.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(det, e);
  assert.ok(capturedPrompt.includes('侦探抓假跳'), 'Real Detective prompt includes fake-Detective alert');

  // 5. Once real Detective counter-claims, bystander Good players get BOTH "真假侦探对跳" AND "识破假消息与诈术"!
  e.meeting.transcript.push({
    speakerId: det.id,
    speakerName: det.name,
    text: `我才是真侦探！${duck1.name}悍跳假侦探撒谎，全票出${duck1.name}！`,
    at: 27000
  });
  g1.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(g1, e);
  assert.ok(capturedPrompt.includes('真假侦探对跳'), 'Other Good seats receive Detective role-clash alert');
  assert.ok(capturedPrompt.includes('识破假消息与诈术'), 'Other Good seats receive anti-lie skepticism reminder');
});

test('Playtest round-6 fixes: denying "说我是炸弹王/鹈鹕" is not wiped by self-confession guard, dead roam-chat alibis are filtered, and fake Detective respects 1-check/round rule', async (t) => {
  // 1. Denying accusations ("4号说我是炸弹王纯属瞎扯", "凭什么说我是鹈鹕？") must NOT be overwritten by sanitizeSelfConfession!
  const bomber = { role: 'demolitionist' };
  const pelican = { role: 'pelican' };
  const bomberDenial = '4号说我是炸弹王纯属瞎扯，我只在图书馆路过，4号自己带弹反咬！';
  const pelicanDenial = '凭什么说我是鹈鹕？我走画廊有3号作证！';
  assert.equal(sanitizeSelfConfession(bomberDenial, bomber, 'FALLBACK'), bomberDenial);
  assert.equal(sanitizeSelfConfession(pelicanDenial, pelican, 'FALLBACK'), pelicanDenial);
  // Real confessions MUST still be blocked!
  assert.equal(sanitizeSelfConfession('其实我是炸弹王，刚给4号埋弹了。', bomber, 'FALLBACK'), 'FALLBACK');
  assert.equal(sanitizeSelfConfession('6号在我肚子里还没消化呢。', pelican, 'FALLBACK'), 'FALLBACK');
  assert.equal(sanitizeSelfConfession('我就是鹈鹕，怎么了。', pelican, 'FALLBACK'), 'FALLBACK');

  // 2. Dead player roam-chat "自称刚从..." clues are dropped from Round-Table prompt, and Round-1 fake Detective brief warns 1-check/round!
  const e = new ManorGameEngine();
  e.registerHuman('sid_r6', { name: '六轮修复' });
  e.startMatch('sid_r6', 1000);
  const [g1, duck, dead3] = e.players;
  g1.role = 'goose';
  duck.role = 'duck';
  dead3.role = 'detective';
  dead3.alive = false;
  g1.addClue(`在红毯宴会厅核对路线：${dead3.name}自称刚从红毯宴会厅来`, null, 0, 20000);
  g1.addClue(`在红毯宴会厅核对路线：${duck.name}自称刚从庄园厨房来`, null, 0, 20100);
  duck.ai.playbook = { ...(duck.ai.playbook || {}), deceptionStyle: 'fake_detective' };
  e.startMeeting(g1, 'bell', '', '红毯宴会厅', 25000);

  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: '心声：盘活人路线\n发言：我走宴会厅，先听2号报路线。' } }] });
  });
  g1.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(g1, e);
  assert.equal(capturedPrompt.includes(`${dead3.name}自称刚从`), false, 'Dead player roam-chat route claim must be filtered out');
  assert.ok(capturedPrompt.includes(`${duck.name}自称刚从`), 'Living player roam-chat route claim stays intact');

  duck.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(duck, e);
  assert.ok(capturedPrompt.includes('每轮只能验1人'), 'Fake Detective prompt warns about 1-check-per-round rule');
});

test('Meeting speaker order rotates clockwise starting from the reporter for both emergency bell and body report', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_order', { name: '发言顺序' });
  e.totalPlayers = 8;
  e.startMatch('sid_order', 1000);
  e.players.forEach((p, idx) => { p.role = idx === 0 ? 'duck' : 'goose'; });
  // Seats: 1号..8号; kill 3号 and 5号 -> alive = [1号, 2号, 4号, 6号, 7号, 8号]
  e.players[2].alive = false;
  e.players[4].alive = false;

  // Emergency bell by 6号 -> clockwise: 6号 -> 7号 -> 8号 -> 1号 -> 2号 -> 4号
  e.startMeeting(e.players[5], 'bell', '', '红毯宴会厅', 25000);
  const bellOrder = e.meeting.speakerQueue.map((id) => e.players.find((p) => p.id === id).name);
  assert.deepEqual(bellOrder, ['6号', '7号', '8号', '1号', '2号', '4号']);

  // Body report by 2号 -> clockwise: 2号 -> 4号 -> 6号 -> 7号 -> 8号 -> 1号
  e.startMeeting(e.players[1], 'body', '5号', '肖像画廊', 26000);
  const bodyOrder = e.meeting.speakerQueue.map((id) => e.players.find((p) => p.id === id).name);
  assert.deepEqual(bodyOrder, ['2号', '4号', '6号', '7号', '8号', '1号']);
});

test('Canadian trap on Pelican swallow (with rescue cancel), Dodo fake-Canadian corpse report, alive Canadian counter-insight, and Wolf Canadian auto-report defense', async (t) => {
  // 1. Pelican swallowing Canadian triggers 1s forced auto-report by Pelican (and digests Canadian on meeting start)
  const e1 = new ManorGameEngine();
  e1.registerHuman('sid_canp1', { name: '吞加拿大' });
  e1.startMatch('sid_canp1', 1000);
  const [peli, can1, g1, duck1] = e1.players;
  peli.role = 'pelican';
  can1.role = 'canadian';
  g1.role = 'goose';
  duck1.role = 'duck';
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  peli.x = kitchen.x; peli.y = kitchen.y;
  can1.x = kitchen.x + 25; can1.y = kitchen.y;
  const tEat = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(e1.pelicanSwallow(peli, can1, tEat), true);
  assert.ok(e1.pendingCanadianReport, 'Pelican swallowing Canadian must schedule 1s forced auto-report');
  e1.step(0.033, tEat + 1100);
  assert.equal(e1.phase, 'alert');
  assert.equal(e1.meeting.reporterId, peli.id);
  assert.equal(e1.meeting.victimName, can1.name);
  assert.equal(e1.meeting.canadianTrigger, true);
  assert.equal(can1.alive, false, 'Canadian digested when auto-report meeting starts');

  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: '心声：冷静圆谎\n发言：我刚进厨房看见尸体就报警了。' } }] });
  });
  peli.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e1.meetingBrain.generateSpeechStream(peli, e1);
  assert.ok(capturedPrompt.includes('加拿大1秒自爆急救辩解指南') && capturedPrompt.includes('吞掉'), 'Pelican receives swallow-specific Canadian defense guide');

  // 2. Rescuing Canadian within 1s cancels pendingCanadianReport!
  const e2 = new ManorGameEngine();
  e2.registerHuman('sid_canp2', { name: '秒救加拿大' });
  e2.startMatch('sid_canp2', 1000);
  const [peli2, can2, sheriff2, duck2] = e2.players;
  peli2.role = 'pelican';
  can2.role = 'canadian';
  sheriff2.role = 'sheriff';
  duck2.role = 'duck';
  peli2.x = kitchen.x; peli2.y = kitchen.y;
  can2.x = kitchen.x + 20; can2.y = kitchen.y;
  sheriff2.x = kitchen.x - 30; sheriff2.y = kitchen.y;
  assert.equal(e2.pelicanSwallow(peli2, can2, tEat), true);
  assert.ok(e2.pendingCanadianReport);
  assert.equal(e2.tryKill(sheriff2, peli2, tEat + 400), true);
  assert.equal(e2.pendingCanadianReport, null, 'Killing Pelican before 1s rescue must cancel Canadian auto-report');
  assert.equal(can2.alive, true);
  assert.equal(can2.swallowedBy, null);

  // 3. Dodo reports corpse to bluff Canadian auto-report; alive Canadian spots that victim is NOT Canadian; Duck mate backs Canadian killer!
  const e3 = new ManorGameEngine();
  e3.registerHuman('sid_candodo', { name: '呆呆装加' });
  e3.startMatch('sid_candodo', 1000);
  const [dodo, canAlive, victim, d1, d2, buddy] = e3.players;
  dodo.role = 'dodo';
  canAlive.role = 'canadian';
  victim.role = 'goose';
  victim.alive = false;
  d1.role = 'duck';
  d2.role = 'demolitionist';
  buddy.role = 'goose';

  // Canadian quietly confides in trusted buddy via roam chat
  syncActionWithChat(canAlive, buddy, `${buddy.name}悄悄告诉你我是加拿大，万一我倒了盯紧报尸人！`, null, e3, 22000, 'vouch');
  assert.ok(buddy.clues.some((c) => c.text.includes('透露自己是加拿大')), 'Trusted buddy remembers Canadian roam confide');

  // Dodo with dodoReportBluff=true rushes to report body!
  const garden = ROOM_ANCHORS['月光后花园'];
  dodo.ai.playbook = { type: 'dodo_subtle_bait', baitRoom: '月光后花园', dodoReportBluff: true };
  dodo.x = garden.x - 80; dodo.y = garden.y;
  e3.bodies.push({ id: 'b_dodo', victimId: victim.id, victimName: victim.name, color: victim.color, x: garden.x, y: garden.y, roomName: '月光后花园' });
  stepAIRoam(dodo, e3, 0.05, 25000);
  assert.equal(e3.phase, 'alert', 'Dodo with dodoReportBluff reports visible corpse to impersonate Canadian auto-report');
  assert.equal(e3.meeting.reporterId, dodo.id);

  dodo.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e3.meetingBrain.generateSpeechStream(dodo, e3);
  assert.ok(capturedPrompt.includes('呆呆鸟高级钓鱼·装刀中加拿大'), 'Dodo body reporter gets fake-Canadian bluff prompt');

  canAlive.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e3.meetingBrain.generateSpeechStream(canAlive, e3);
  assert.ok(
    capturedPrompt.includes('加拿大独家视角') && capturedPrompt.includes('100% 不是加拿大') && capturedPrompt.includes('切忌把票投给'),
    'Alive Canadian knows victim is not Canadian and avoids voting Dodo'
  );

  // Dodo reporting a BOMB corpse uses bomb-guilt bluff instead of fake Canadian auto-report!
  e3.startMeeting(dodo, 'body', victim.name, '玻璃花房', 27000, false, 'bomb');
  await e3.meetingBrain.generateSpeechStream(dodo, e3);
  assert.ok(capturedPrompt.includes('装心虚炸弹王') && !capturedPrompt.includes('装刀中加拿大'), 'Dodo reporting bomb corpse bluffs as Bomber, not Canadian');

  // Wolf teammate backing up Canadian-reporting partner
  e3.startMeeting(d1, 'body', canAlive.name, '月光后花园', 28000, true);
  d2.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e3.meetingBrain.generateSpeechStream(d2, e3);
  assert.ok(capturedPrompt.includes('硬扣死者是加拿大'), 'Duck mate gets Canadian-defense backup cue when partner reports body');
});

test('Pelican bomb interactions: swallowing a bomb carrier kills BOTH on detonation (freeing other belly victims), while passing a bomb onto Pelican kills only Pelican and frees belly', () => {
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  const t0 = 40000;

  // Case A: Pelican swallows someone carrying a bomb (while also holding an innocent bystander in belly)
  const eA = new ManorGameEngine();
  eA.registerHuman('sid_pba', { name: '吞弹同归' });
  eA.startMatch('sid_pba', 1000);
  const [peliA, bomberA, victimA, bystanderA, gA1, gA2] = eA.players;
  peliA.role = 'pelican';
  bomberA.role = 'demolitionist';
  victimA.role = 'goose';
  bystanderA.role = 'goose';
  gA1.role = 'goose';
  gA2.role = 'goose';
  peliA.x = kitchen.x; peliA.y = kitchen.y;
  bomberA.x = kitchen.x + 20; bomberA.y = kitchen.y;
  victimA.x = kitchen.x + 30; victimA.y = kitchen.y;
  bystanderA.x = kitchen.x - 20; bystanderA.y = kitchen.y;
  gA1.x = 2400; gA1.y = 200;
  gA2.x = 2400; gA2.y = 240;

  // Pelican first swallows bystanderA, then bomberA plants bomb on victimA, then Pelican swallows victimA!
  assert.equal(eA.pelicanSwallow(peliA, bystanderA, t0), true);
  peliA.lastEatAt = 0;
  assert.equal(eA.tryKill(bomberA, victimA, t0 + 1000), true);
  assert.ok(victimA.bomb, 'Bomb planted on victimA');
  assert.equal(eA.pelicanSwallow(peliA, victimA, t0 + 1200), true);
  assert.ok(victimA.bomb, 'Swallowing bomb carrier MUST keep bomb ticking inside Pelican stomach');

  // Bomb explodes inside Pelican's stomach -> BOTH victimA and peliA die together; bystanderA pops out ALIVE!
  const expAt = victimA.bomb.explodesAt + 50;
  eA.stepBombs(expAt);
  assert.equal(victimA.alive, false, 'Swallowed bomb carrier dies on belly explosion');
  assert.equal(peliA.alive, false, 'Pelican that swallowed bomb carrier dies together with them');
  assert.equal(bystanderA.alive, true, 'Other innocent inside Pelican belly is released alive when Pelican explodes');
  assert.equal(bystanderA.swallowedBy, null);
  assert.ok(eA.bodies.some((b) => b.victimId === victimA.id && b.cause === 'bomb'));
  assert.ok(eA.bodies.some((b) => b.victimId === peliA.id && b.cause === 'bomb'));

  // Case B: Bomb passed ONTO Pelican (outside) while holding bystanderB in belly -> ONLY Pelican dies, bystanderB freed!
  const eB = new ManorGameEngine();
  eB.registerHuman('sid_pbb', { name: '传弹放人' });
  eB.startMatch('sid_pbb', 1000);
  const [peliB, bomberB, carrierB, bystanderB, gB1, gB2] = eB.players;
  peliB.role = 'pelican';
  bomberB.role = 'demolitionist';
  carrierB.role = 'goose';
  bystanderB.role = 'goose';
  gB1.role = 'goose';
  gB2.role = 'goose';
  peliB.x = kitchen.x; peliB.y = kitchen.y;
  bomberB.x = kitchen.x + 20; bomberB.y = kitchen.y;
  carrierB.x = kitchen.x + 35; carrierB.y = kitchen.y;
  bystanderB.x = kitchen.x - 20; bystanderB.y = kitchen.y;
  gB1.x = 2400; gB1.y = 200;
  gB2.x = 2400; gB2.y = 240;

  assert.equal(eB.pelicanSwallow(peliB, bystanderB, t0), true);
  assert.equal(eB.tryKill(bomberB, carrierB, t0 + 1000), true);
  // Arm bomb & pass from carrierB onto peliB
  eB.stepBombs(t0 + 3000);
  assert.equal(eB.tryPassBomb(carrierB, peliB, t0 + 3500), true);
  assert.ok(peliB.bomb && !carrierB.bomb);
  eB.stepBombs(peliB.bomb.explodesAt + 50);
  assert.equal(peliB.alive, false, 'Pelican holding passed bomb dies on explosion');
  assert.equal(carrierB.alive, true, 'Original passer survives cleanly');
  assert.equal(bystanderB.alive, true, 'Victim inside Pelican belly is freed alive when passed bomb blows up Pelican');
  assert.equal(bystanderB.swallowedBy, null);
});

test('Sheriff wakes up with 3-player endgame strike option instead of walking passively into the last Wolf knife', () => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_sh3', { name: '残局警长' });
  e.startMatch('sid_sh3', 1000);
  const [sheriff, duck, det] = e.players;
  sheriff.role = 'sheriff';
  duck.role = 'duck';
  det.role = 'detective';
  e.players.slice(3).forEach((p) => { p.alive = false; });

  const kitchen = ROOM_ANCHORS['庄园厨房'];
  sheriff.x = kitchen.x; sheriff.y = kitchen.y;
  duck.x = kitchen.x + 120; duck.y = kitchen.y;
  det.x = 2400; det.y = 200;
  sheriff.lastKillAt = 0;
  e.roamStartedAt = 1000;
  const tNow = 40000;
  const radar = buildSpatialRadar(sheriff, e, tNow);
  const opts = buildTacticalOptions(sheriff, e, radar, tNow);
  const strikeOpt = opts.find((o) => o.action === 'strike' && o.targetId === duck.id);
  assert.ok(strikeOpt, 'Sheriff in 3-player endgame must get a strike option against visible opponent');
  assert.ok(strikeOpt.label.includes('3人残局决胜斩杀') && strikeOpt.desc.includes('3人残局生死战'), 'Strike option explicitly highlights 3-player endgame urgency');
});

test('3-player endgame mis-ejection realization: Good players immediately react when ejecting someone fails to end the match and suspect the living pusher', async (t) => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_end3', { name: '残局警醒' });
  e.startMatch('sid_end3', 1000);
  const [ejectedGoose, det, duck, sheriff] = e.players;
  ejectedGoose.role = 'goose';
  det.role = 'detective';
  duck.role = 'duck';
  sheriff.role = 'sheriff';
  e.players.slice(4).forEach((p) => { p.alive = false; });

  // Round-Table meeting where duck aggressively pushes ejectedGoose out!
  e.startMeeting(sheriff, 'body', e.players[4].name, '红毯宴会厅', 25000);
  e.meeting.transcript.push({
    speakerId: duck.id,
    speakerName: duck.name,
    text: `我跟${sheriff.name}一起赶到时，${ejectedGoose.name}单人站在尸体旁，归票${ejectedGoose.name}！`,
    at: 25500
  });
  e.phase = 'vote';
  e.castVote(duck.id, ejectedGoose.id, 26000);
  e.castVote(sheriff.id, ejectedGoose.id, 26100);
  e.castVote(det.id, ejectedGoose.id, 26200);
  e.castVote(ejectedGoose.id, duck.id, 26300);
  e.tallyVotesAndEject(26500);
  assert.equal(ejectedGoose.alive, false);

  // Resume roam into 3-player endgame (det, duck, sheriff) -> match did NOT end!
  e.phaseEndsAt = 32000;
  e.step(0.05, 32050);
  assert.equal(e.phase, 'roam');

  // Both Sheriff and Detective immediately realize "上轮投错了" and suspect pusher duck!
  assert.ok(sheriff.bubbleText.includes('还没结束') && sheriff.bubbleText.includes(duck.name), 'Sheriff reacts with live realization bubble naming pusher');
  assert.ok(det.lastThought.includes('投错了') && det.lastThought.includes(duck.name), 'Detective realizes previous ejection was wrong');
  assert.ok((sheriff.suspectScores.get(duck.name) || 0) >= 28, 'Sheriff raises suspicion on living pusher of mis-ejected seat');
  assert.equal(duck.bubbleText.includes('投错了'), false, 'Duck killer does NOT pop Good-team mis-ejection panic bubble');

  // And if a 3-player meeting starts, Round-Table prompt explicitly highlights the mis-ejection & pusher!
  e.startMeeting(det, 'bell', '', '红毯宴会厅', 55000);
  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: `心声：上轮投错了，锁定${duck.name}\n发言：上轮投了${ejectedGoose.name}游戏没结束，带头推他的${duck.name}必是狼，投${duck.name}！` } }] });
  });
  sheriff.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  await e.meetingBrain.generateSpeechStream(sheriff, e);
  assert.ok(
    capturedPrompt.includes('3人决胜轮复盘') && capturedPrompt.includes(ejectedGoose.name) && capturedPrompt.includes(duck.name),
    '3-player meeting prompt explicitly points out mis-ejection and living pusher'
  );
});

test('Anti-Dodo cross-round radar & vote guard: Good, Duck, and Pelican all remember Round-1 Dodo baiters and refuse to hand blatant Dodo a solo win', async (t) => {
  const e = new ManorGameEngine();
  e.registerHuman('sid_antidodo', { name: '防呆呆鸟' });
  e.startMatch('sid_antidodo', 1000);
  const [dodo, g1, duck, peli, g2, victim] = e.players;
  dodo.role = 'dodo';
  g1.role = 'goose';
  duck.role = 'duck';
  peli.role = 'pelican';
  g2.role = 'sheriff';
  victim.role = 'goose';
  victim.alive = false;

  // Round 1 history: dodo blatantly baited ("投我没意见") and g1 flagged dodo
  e.meetingHistory = [
    {
      round: 1,
      caseInfo: '2号报尸体',
      highlights: [`${dodo.name}:「我路线乱我认，投我没意见。」`, `${g1.name}:「${dodo.name}像呆呆鸟，别投。」`],
      hardAccusations: [],
      voteSummary: '弃票(4票)',
      outcome: '多数弃票！无人被放逐'
    }
  ];

  // Round 2 meeting: even if LLM tries to vote out blatant dodo, guard blocks Good, Duck, AND Pelican from handing Dodo a solo win!
  e.startMeeting(dodo, 'body', victim.name, '幽暗地窖', 35000);
  e.meeting.transcript.push({
    speakerId: dodo.id,
    speakerName: dodo.name,
    text: '真不是我刀的，怎么路过就自动报警了，别因为他是加拿大就投我啊！',
    at: 35200
  });

  let lastPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    lastPrompt = JSON.parse(options.body).messages[1].content;
    return Response.json({ choices: [{ message: { content: `理由：${dodo.name}自爆\n投票：${dodo.name}` } }] });
  });
  for (const p of [g1, duck, peli]) {
    p.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  }
  const votes = await e.meetingBrain.decideAllVotesParallel([g1, duck, peli], e);
  for (const v of votes) {
    assert.notEqual(v.targetName, dodo.name, `Voter ${v.playerId} must NOT hand blatant Dodo a solo win`);
  }
  assert.ok(lastPrompt.includes('高度防呆呆鸟预警') && lastPrompt.includes(dodo.name), 'Prompt injects cross-round anti-Dodo alert');
});

test('Round-1 subtle-Dodo discipline & mid-sentence speech cutoff repair', async (t) => {
  const e = new ManorGameEngine();
  e.enableSpecialRoles = true;
  e.totalPlayers = 8;
  e.registerHuman('sid_r1dodo', { name: '首轮防呆' });
  e.startMatch('sid_r1dodo', 1000);
  const [g1, duck, peli, dodo1, dodo2, g2, g3, victim] = e.players;
  g1.role = 'goose';
  duck.role = 'morphling';
  peli.role = 'pelican';
  dodo1.role = 'dodo';
  dodo2.role = 'goose';
  g2.role = 'sheriff';
  g3.role = 'detective';
  victim.role = 'goose';
  victim.alive = false;

  // Round 1 meeting with 7 alive: dodo1 uses subtle soft-flaw bait ("那段再说" + "路线有点乱")
  e.startMeeting(g2, 'body', victim.name, '肖像画廊', 20000);
  e.meeting.transcript.push(
    {
      speakerId: dodo1.id,
      speakerName: dodo1.name,
      text: '我中间还晃去厨房附近，路线有点乱，陪死者那段再说，票我不反对。',
      at: 20100
    },
    {
      speakerId: g3.id,
      speakerName: g3.name,
      text: `${dodo1.name}路线有点怪，大家先看看。`,
      at: 20200
    }
  );

  let votePrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    if (body.messages[0].content.includes('圆桌投票决策器')) {
      votePrompt = body.messages[1].content;
      return Response.json({ choices: [{ message: { content: `理由：${dodo1.name}路线乱\n投票：${dodo1.name}` } }] });
    }
    return Response.json({
      choices: [
        {
          message: {
            content: '心声：提醒变形鸭\n发言：我是8号，我在肖像画廊也亲眼撞见两个4号，5号这点没说谎，别盲投5号。真凶是冒充4号的变形鸭，1号、2号补画廊那段动向，谁贴过'
          }
        }
      ]
    });
  });

  for (const p of [g1, duck, peli]) {
    p.llmConfig = { enabled: true, apiKey: 'k', baseUrl: 'http://fixture.invalid', model: 'm' };
  }
  const votes = await e.meetingBrain.decideAllVotesParallel([g1, duck, peli], e);
  for (const v of votes) {
    assert.notEqual(v.targetName, dodo1.name, `Round-1 voter ${v.playerId} must NOT blindly eject subtle Dodo baiter`);
  }
  assert.ok(votePrompt.includes('首轮防呆呆鸟纪律'), 'Round-1 prompt includes anti-Dodo discipline banner');
  assert.ok(votePrompt.includes('高度防呆呆鸟预警') && votePrompt.includes(dodo1.name), 'Subtle Dodo baiter triggers warning banner');

  // Verify mid-sentence cutoff repair cleanly strips dangling "，谁贴过" into complete sentence ending with "。"
  const speechRes = await e.meetingBrain.generateSpeechStream(g1, e);
  assert.equal(
    speechRes.speech,
    '我是8号，我在肖像画廊也亲眼撞见两个4号，5号这点没说谎，别盲投5号。真凶是冒充4号的变形鸭，1号、2号补画廊那段动向。',
    'Mid-sentence token cutoff is cleanly repaired to last complete clause'
  );
});

test('Playtest round-7 bug fixes: self-face Morphling avoid says "假1号", hard-proof ejection does not falsely blame co-voter, and local speech rebuts presser instead of calling them alibi buddy', () => {
  const e = new ManorGameEngine();
  e.enableSpecialRoles = true;
  e.registerHuman('sid_r7', { name: '排障修Bug' });
  e.startMatch('sid_r7', 1000);
  const [p1, morph, p3, p4, p5, p6] = e.players;
  p1.role = 'canadian';
  morph.role = 'morphling';
  p3.role = 'detective';
  p4.role = 'pelican';
  p5.role = 'goose';
  p6.role = 'goose';

  // 1) Morphling disguised as p1 -> p1 avoiding morph must show "假1号", NEVER "1号"!
  const hall = ROOM_ANCHORS['红毯宴会厅'];
  const lib = ROOM_ANCHORS['古典图书馆'];
  p1.x = hall.x; p1.y = hall.y;
  morph.x = lib.x; morph.y = lib.y;
  // Keep bystanders out of roam-chat range so random banter does not overwrite p1's avoid order
  for (const other of [p3, p4, p5, p6]) { other.x = lib.x; other.y = lib.y; }
  morph.morph = { name: p1.name, color: p1.color, hat: p1.hat, expiresAt: 40000 };
  p1.ai.tactical = { action: 'avoid', targetId: morph.id, expiresAt: 35000, lastAskedAt: 25000 };
  stepAIRoam(p1, e, 0.05, 25000);
  assert.ok(
    p1.statusText.includes(`假${p1.name}`) && !p1.statusText.endsWith(` ${p1.name}`),
    `Self-face Morphling avoid must show 假${p1.name}, got: ${p1.statusText}`
  );

  // 2) 3-player endgame when p1 already held hard proof on ejected morph -> do NOT falsely add +28 suspicion on co-voter p3!
  p5.alive = false;
  p6.alive = false;
  morph.alive = true;
  p1.addClue(`当面看见 ${morph.name} 解除变身`, morph.name, 100, 26000, true);
  e.startMeeting(p1, 'body', p5.name, '幽暗地窖', 27000);
  e.meeting.transcript.push({ speakerId: p3.id, speakerName: p3.name, text: `我投${morph.name}。` });
  e.meeting.transcript.push({ speakerId: p4.id, speakerName: p4.name, text: `别投${morph.name}，我投${p3.name}。` });
  e.phase = 'vote';
  e.castVote(p1.id, morph.id, 27100);
  e.castVote(p3.id, morph.id, 27200);
  e.castVote(p4.id, morph.id, 27300);
  e.castVote(morph.id, p1.id, 27400);
  e.tallyVotesAndEject(28000);
  assert.equal(e.meetingHistory.length, 1, 'The last ballot and the deadline settle the meeting only once');
  const p3SusBefore = p1.suspectScores.get(p3.name) || 0;
  e.phaseEndsAt = 34000;
  e.step(0.05, 34050);
  assert.deepEqual(e.meetingHistory.at(-1).ejectedPushers, [p3.name]);
  assert.equal(p1.suspectScores.get(p3.name) || 0, p3SusBefore, 'Player with hard proof on ejected morph must not falsely gain +28 suspicion on co-voter');

  // 3) Local speech & alibi check: when p4 presses p1 ("上轮1号带头推...1号先交代"), p1 must rebut p4 instead of saying "和4号互证"!
  p1.suspectScores.set(p4.name, -18);
  e.startMeeting(p4, 'bell', null, '红毯宴会厅', 40000);
  const others = [p3.name, p4.name];
  assert.ok(!buildCompactContext(p1, e, others, null, 'speech').includes('重点复盘是不是他在带节奏'));
  assert.ok(!buildCompactContext(p4, e, [p1.name, p3.name], null, 'vote').includes('3人决胜轮复盘'));
  assert.match(buildCompactContext(p3, e, [p1.name, p4.name], null, 'vote'), /至少一人/);
  e.meeting.transcript.push({
    speakerId: p4.id,
    speakerName: p4.name,
    text: `红毯厅碰见${p1.name}和${p3.name}。上轮${p1.name}带头推${morph.name}游戏却没结束，${p1.name}先交代离开雪茄厅后的完整动线。`,
    at: 40100
  });
  const localRes = e.meetingBrain.runLocalDebate(p1, e, [p3.name, p4.name]);
  assert.ok(
    !localRes.speech.includes(`和${p4.name}互证`) && localRes.speech.includes(p4.name),
    `Local speech must rebut presser ${p4.name} instead of hailing them as alibi partner, got: ${localRes.speech}`
  );
});

test('Zhipu GLM API uses thinking.type enabled/disabled without unsupported reasoning_effort', async (t) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    bodies.push(JSON.parse(options.body));
    return Response.json({ choices: [{ message: { content: '好', reasoning_content: '思考中' } }] });
  });
  const baseCfg = { enabled: true, apiKey: 'zhipu-key', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-4.5-air' };
  await fastSingleCompletion({ ...baseCfg, thinkingEffort: 'none' }, [{ role: 'user', content: 'hi' }], { maxTokens: 64 });
  await fastSingleCompletion({ ...baseCfg, thinkingEffort: 'medium' }, [{ role: 'user', content: 'hi' }], { maxTokens: 64 });
  assert.deepEqual(bodies[0].thinking, { type: 'disabled' }, 'Zhipu thinkingEffort=none sends thinking.type=disabled');
  assert.equal(bodies[0].reasoning_effort, undefined, 'Zhipu does not send unsupported reasoning_effort');
  assert.deepEqual(bodies[1].thinking, { type: 'enabled' }, 'Zhipu thinkingEffort=medium sends thinking.type=enabled');
  assert.equal(bodies[1].reasoning_effort, undefined, 'Zhipu thinking enabled does not send reasoning_effort');
  assert.ok(bodies[1].max_tokens >= 3400, 'Zhipu medium thinking gets token headroom');
});

test('Always-thinking Zhipu glm-5.3-flash: passes reasoning_effort=low, auto-upgrades none->low on HTTP 400, retries empty content with boosted low, and hides none in probe', async (t) => {
  const bodies = [];
  let streamAttempt = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (body.thinking?.type === 'disabled') {
      return Response.json(
        { error: { message: '该模型始终思考，不支持关闭思考；请使用 low、high 或 max。' } },
        { status: 400 }
      );
    }
    if (body.stream) {
      streamAttempt++;
      if (streamAttempt === 1) {
        return Response.json({ choices: [{ message: { content: '', reasoning_content: '太长了' } }] });
      }
      return Response.json({ choices: [{ message: { content: '心声：推理完毕\n发言：我走图书馆见3号，先听4号补路线。' } }] });
    }
    return Response.json({ choices: [{ message: { content: '45', reasoning_content: '17+28=45' } }] });
  });

  const cfg = { enabled: true, apiKey: 'zhipu-key', baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3-flash' };

  // 1) Probe detects alwaysThinking and hides 'none'
  const probe = await detectThinkingSupport(cfg);
  assert.equal(probe.ok, true);
  assert.equal(probe.alwaysThinking, true);
  assert.equal(probe.levels.some((l) => l.value === 'none'), false, 'Probe hides unsupported none option for always-thinking model');

  // 2) Roam banter requesting thinkingEffort='none' transparently upgrades to low without throwing HTTP 400!
  const banter = await fastSingleCompletion({ ...cfg, thinkingEffort: 'none' }, [{ role: 'user', content: 'hi' }], { maxTokens: 64 });
  assert.equal(banter.content, '45');
  const lastBanterBody = bodies.at(-1);
  assert.equal(lastBanterBody.thinking?.type, 'enabled');
  assert.equal(lastBanterBody.reasoning_effort, 'low');

  // 3) Empty-content stream retry boosts low max_tokens instead of crashing with thinkingEffort='none'!
  const streamRes = await streamChatCompletion({ ...cfg, thinkingEffort: 'low' }, [{ role: 'user', content: 'speak' }], { maxTokens: 320 });
  assert.ok(streamRes.content.includes('我走图书馆见3号'), 'Always-thinking empty-content retry recovers cleanly with boosted low');
  assert.ok(bodies.at(-1).max_tokens > bodies.at(-2).max_tokens, 'Retry boosts max_tokens headroom');
});

test('Multi-room online manager isolates rooms & per-player APIs, enforces default-off host sharing, cleans up empty rooms, and blocks SSRF base URLs', () => {
  // 1) SSRF guard blocks loopback / private / link-local URLs while allowing public provider HTTPS URLs
  assert.doesNotThrow(() => validateSafeBaseUrl('https://api.deepseek.com'));
  assert.doesNotThrow(() => validateSafeBaseUrl('https://open.bigmodel.cn/api/paas/v4'));
  for (const bad of [
    'http://127.0.0.1:8080/v1',
    'http://localhost:11434/v1',
    'http://169.254.169.254/latest/meta-data',
    'http://192.168.1.10/v1',
    'http://10.0.0.5/v1',
    'http://[::1]:3000/v1',
    'file:///etc/passwd'
  ]) {
    assert.throws(() => validateSafeBaseUrl(bad), /安全限制|仅支持/, `Should block unsafe Base URL: ${bad}`);
  }

  // 2) Multi-room creation, public vs private listing, and strict isolation
  const rm = new RoomManager({ defaultShareHostLlm: false, silent: true });
  const rA = rm.createRoom({ isPublic: true, now: 1000 });
  const rB = rm.createRoom({ isPublic: false, now: 1000 });
  assert.equal(rA.ok, true);
  assert.equal(rB.ok, true);
  assert.notEqual(rA.code, rB.code);
  assert.equal(rA.room.engine.shareHostLlmForBots, false, 'Online rooms default shareHostLlmForBots to false');

  const mkSock = () => ({ readyState: 1, sent: [], send(msg) { this.sent.push(JSON.parse(msg)); }, close() { this.readyState = 3; } });
  const s1 = mkSock();
  const s2 = mkSock();
  const s3 = mkSock();

  assert.equal(rm.joinRoom(rA.code, 'c1', s1, { now: 1100 }).ok, true);
  assert.equal(rm.joinRoom(rA.code, 'c2', s2, { now: 1200 }).ok, true);
  assert.equal(rm.joinRoom(rB.code, 'c3', s3, { now: 1300 }).ok, true);

  // Public list shows rA (2 connected humans) and hides private rB!
  const listed = rm.listPublicRooms();
  assert.equal(listed.length, 1);
  assert.equal(listed[0].code, rA.code);
  assert.equal(listed[0].humansCount, 2);

  // Per-player independent API config inside the same room without leaking keys or sharing host key by default
  rm.handleMessage('c1', {
    type: 'update_human',
    config: { name: '房主甲', llmConfig: { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-host-only' } }
  });
  rm.handleMessage('c2', {
    type: 'update_human',
    config: { name: '好友乙', llmConfig: { enabled: true, baseUrl: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3-flashx', apiKey: 'sk-guest-only' } }
  });
  rm.handleMessage('c1', { type: 'start_match' }, 2000);
  const p1 = rA.room.engine.players.find((p) => p.id === 'c1');
  const p2 = rA.room.engine.players.find((p) => p.id === 'c2');
  const bot = rA.room.engine.players.find((p) => p.id !== 'c1' && p.id !== 'c2');
  assert.equal(rA.room.engine.getPlayerLlmConfig(p1)?.model, 'deepseek-flash');
  assert.equal(rA.room.engine.getPlayerLlmConfig(p2)?.model, 'glm-5.3-flashx');
  assert.equal(rA.room.engine.getPlayerLlmConfig(bot), null, 'Unconfigured bot does NOT consume host API when shareHostLlmForBots=false');

  // Snapshot exposes roomCode/isPublic and NEVER leaks any API keys
  const snap2 = JSON.stringify(rA.room.engine.getSnapshotFor('c2', 2100));
  assert.ok(snap2.includes(rA.code) && !snap2.includes('sk-host-only') && !snap2.includes('sk-guest-only'));

  // Room B stays unaffected in lobby
  assert.equal(rB.room.engine.phase, 'lobby');

  // Empty lobby room B is reaped after TTL
  rm.leaveRoom('c3', s3, 3000);
  rm.cleanupEmptyRooms(3000 + 4 * 60 * 1000);
  assert.equal(rm.getRoom(rB.code), null, 'Empty lobby room is cleaned up after TTL');
  assert.notEqual(rm.getRoom(rA.code), null, 'Active room A remains alive');
});

test('Coach nickname, post-game murder timeline, and model tags appear in summary without leaking API keys', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', {
    name: '幽默大魔王',
    color: '#38bdf8',
    llmConfig: {
      enabled: true,
      baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
      model: 'glm-5.3-flashx',
      apiKey: 'sk-secret-never-leak'
    }
  });
  // Empty nickname resets cleanly to skin default name
  g.registerHuman('h2', { name: '临时名', color: '#fb923c' });
  g.registerHuman('h2', { name: '', color: '#fb923c' });
  assert.equal(g.humans.get('h1').name, '幽默大魔王');
  assert.equal(g.humans.get('h2').name, 'Claude');

  g.totalPlayers = 5;
  g.duckCount = 1;
  g.enableSpecialRoles = false;
  g.startMatch('h1', 10000);

  const duck = g.players.find((p) => p.role === 'duck');
  const victim = g.players.find((p) => p.role !== 'duck');
  const reporter = g.players.find((p) => p.role !== 'duck' && p.id !== victim.id);

  // Trigger lights-out + kill + body report + finishMatch
  g.lastSabotageAt = 0;
  assert.equal(g.triggerLightsOut(duck, 45000), true);
  duck.x = victim.x;
  duck.y = victim.y;
  duck.lastKillAt = 0;
  g.roamStartedAt = 0;
  assert.equal(g.tryKill(duck, victim, 52000), true);
  g.startMeeting(reporter, 'body', victim.name, '书房', 60000, false);
  g.finishMatch('goose', '测试结束', 85000);

  const sum = g.summary;
  assert.ok(sum, 'Summary created');
  assert.equal(sum.durationSec, 75);
  assert.ok(Array.isArray(sum.timeline) && sum.timeline.length >= 3, 'Timeline records sabotage, kill, and meeting');
  assert.ok(sum.timeline.some((e) => e.kind === 'sabotage' && e.time === '00:35'));
  assert.ok(sum.timeline.some((e) => e.kind === 'kill' && e.time === '00:42'));
  assert.ok(sum.timeline.some((e) => e.kind === 'meeting' && e.time === '00:50'));

  const h1Row = sum.roster.find((r) => r.id === 'h1');
  const botRow = sum.roster.find((r) => !r.isHuman);
  assert.equal(h1Row.isHuman, true);
  assert.equal(h1Row.coachName, '幽默大魔王');
  assert.equal(h1Row.llmModel, 'glm-5.3-flashx');
  assert.equal(botRow.isHuman, false);
  assert.equal(botRow.llmModel, '内置瞬算');
  assert.ok(!JSON.stringify(sum).includes('sk-secret-never-leak'), 'Summary must never contain API keys');
});

test('Security: F12 seat-ID hijack is blocked by private authToken and baseUrl swap wipes stored API key', () => {
  const rm = new RoomManager({ silent: true });
  const r = rm.createRoom({ isPublic: true, now: 1000 });
  const mkSock = () => ({ readyState: 1, closed: false, sent: [], send(m) { this.sent.push(m); }, close() { this.closed = true; this.readyState = 3; } });

  const victimSock = mkSock();
  const attackerSock = mkSock();
  const vJoin = rm.joinRoom(r.code, 'u_victim', victimSock, { now: 1100 });
  assert.equal(vJoin.ok, true);
  assert.ok(vJoin.authToken && vJoin.authToken.length >= 32, 'Server issues high-entropy private authToken');

  rm.handleMessage('u_victim', {
    type: 'update_human',
    config: {
      name: '受害者',
      llmConfig: { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-victim-secret' }
    }
  });

  // 1) Snapshot and public room list MUST NEVER leak authToken or apiKey
  const aJoin = rm.joinRoom(r.code, 'u_other', mkSock(), { now: 1150 });
  assert.equal(aJoin.ok, true);
  const snapOther = JSON.stringify(r.room.engine.getSnapshotFor('u_other', 1200));
  assert.ok(!snapOther.includes(vJoin.authToken), 'Private authToken must never appear in room snapshots');
  assert.ok(!snapOther.includes('sk-victim-secret'), 'API key must never appear in room snapshots');

  // 2) Attacker copies u_victim from F12 snapshot and tries to take over without token or with wrong token -> BLOCKED
  const hijackNoTok = rm.joinRoom(r.code, 'u_victim', attackerSock, { now: 1250 });
  assert.equal(hijackNoTok.ok, false);
  assert.equal(hijackNoTok.code, 'auth_failed');
  assert.equal(victimSock.closed, false, 'Failed hijack must not disconnect the real victim');

  const hijackWrongTok = rm.joinRoom(r.code, 'u_victim', attackerSock, { now: 1260, authToken: 'wrong-token' });
  assert.equal(hijackWrongTok.ok, false);
  assert.equal(hijackWrongTok.code, 'auth_failed');

  // 3) Real victim reconnecting with valid authToken succeeds
  const victimRejoin = rm.joinRoom(r.code, 'u_victim', mkSock(), { now: 1300, authToken: vJoin.authToken });
  assert.equal(victimRejoin.ok, true);

  // 4) Defense-in-depth: updating model on SAME baseUrl preserves key, but changing baseUrl without apiKey WIPES old key!
  rm.handleMessage('u_victim', {
    type: 'update_human',
    config: { llmConfig: { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-reasoner' } }
  });
  assert.equal(r.room.engine.humans.get('u_victim').llmConfig.apiKey, 'sk-victim-secret');

  rm.handleMessage('u_victim', {
    type: 'update_human',
    config: { llmConfig: { enabled: true, baseUrl: 'https://evil-attacker.example/v1', model: 'steal' } }
  });
  assert.equal(
    r.room.engine.humans.get('u_victim').llmConfig.apiKey,
    '',
    'Changing baseUrl without explicitly passing apiKey MUST wipe stored apiKey'
  );
});

test('Spectator mode, mid-match spectator join, and host-only lobby kick work cleanly', () => {
  const rm = new RoomManager({ silent: true });
  const r = rm.createRoom({ isPublic: true, now: 1000 });
  const mkSock = () => ({ readyState: 1, closed: false, sent: [], send(m) { this.sent.push(m); }, close() { this.closed = true; this.readyState = 3; } });

  const sHost = mkSock();
  const sGuest = mkSock();
  const sIdle = mkSock();
  assert.equal(rm.joinRoom(r.code, 'host1', sHost, { now: 1100 }).ok, true);
  assert.equal(rm.joinRoom(r.code, 'guest1', sGuest, { now: 1150 }).ok, true);
  assert.equal(rm.joinRoom(r.code, 'idle1', sIdle, { now: 1180 }).ok, true);

  // Non-host cannot kick anyone
  assert.equal(rm.handleMessage('guest1', { type: 'kick_human', targetId: 'idle1' }, 1200), false);
  assert.equal(r.room.engine.humans.has('idle1'), true);

  // Host kicks idle1 in lobby
  assert.equal(rm.handleMessage('host1', { type: 'kick_human', targetId: 'idle1' }, 1250), true);
  assert.equal(r.room.engine.humans.has('idle1'), false);
  assert.equal(sIdle.closed, true);
  assert.ok(sIdle.sent.some((m) => m.includes('"code":"kicked"')));

  // Host switches to pure spectator mode and starts a 5-player match
  rm.handleMessage('host1', { type: 'update_human', config: { spectator: true } }, 1300);
  rm.handleMessage('host1', { type: 'update_lobby', settings: { totalPlayers: 5 } }, 1350);
  rm.handleMessage('host1', { type: 'start_match' }, 1400);

  const e = r.room.engine;
  assert.equal(e.phase, 'roam');
  assert.equal(e.players.length, 5);
  assert.equal(e.players.some((p) => p.id === 'host1'), false, 'Spectating host does not take a fighter seat');
  assert.equal(e.players.some((p) => p.id === 'guest1'), true, 'Seated guest owns a fighter');

  const hostSnap = e.getSnapshotFor('host1', 1500);
  assert.equal(hostSnap.omniscient, true);
  assert.equal(hostSnap.me, null);

  // Mid-match latecomer joins cleanly into omniscient spectator view
  const sLate = mkSock();
  assert.equal(rm.joinRoom(r.code, 'late1', sLate, { now: 1600 }).ok, true);
  const lateSnap = e.getSnapshotFor('late1', 1650);
  assert.equal(lateSnap.omniscient, true);
  assert.equal(lateSnap.me, null);
});

test('Custom per-role toggles and lobby presets control exact dealt roles', () => {
  const g = new ManorGameEngine();
  g.registerHuman('host', { name: '房主' });

  // 1) Pure logic preset: only sheriff, detective, canadian, morphling enabled (no dodo/pelican/bomber)
  g.updateLobbySettings(
    {
      totalPlayers: 6,
      duckCount: 1,
      enabledRoles: {
        sheriff: true,
        detective: true,
        canadian: true,
        morphling: true,
        demolitionist: false,
        pelican: false,
        dodo: false
      }
    },
    'host'
  );
  assert.equal(g.enableSpecialRoles, true);
  g.startMatch('host', 2000);
  const roles1 = g.players.map((p) => p.role);
  assert.ok(roles1.includes('morphling'), 'Explicitly chosen single special duck must be dealt');
  assert.ok(roles1.includes('sheriff') && roles1.includes('detective') && roles1.includes('canadian'));
  assert.equal(roles1.includes('dodo'), false, 'Disabled dodo must not be dealt');
  assert.equal(roles1.includes('pelican'), false, 'Disabled pelican must not be dealt');
  assert.equal(roles1.includes('demolitionist'), false, 'Disabled demolitionist must not be dealt');

  // 2) Pure preset (all specials off) -> only duck + goose
  g.returnToLobby('host');
  g.updateLobbySettings(
    {
      totalPlayers: 6,
      duckCount: 1,
      enabledRoles: {
        sheriff: false,
        detective: false,
        canadian: false,
        morphling: false,
        demolitionist: false,
        pelican: false,
        dodo: false
      }
    },
    'host'
  );
  assert.equal(g.enableSpecialRoles, false);
  g.startMatch('host', 4000);
  const roles2 = g.players.map((p) => p.role);
  assert.ok(roles2.every((r) => r === 'duck' || r === 'goose'), `Expected pure duck/goose, got: ${roles2.join(',')}`);
  assert.equal(roles2.filter((r) => r === 'duck').length, 1);
});

test('Audit P1: host disconnect/transfer immediately disables shareHostLlmForBots so new host is never auto-billed', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  const keyA = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-host-a' };
  const keyB = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-guest-b' };
  g.registerHuman('hostA', { name: '原房主', llmConfig: keyA });
  g.registerHuman('guestB', { name: '新房主', llmConfig: keyB });
  assert.equal(g.hostId, 'hostA');

  // Original host explicitly enables sharing
  g.updateLobbySettings({ shareHostLlmForBots: true }, 'hostA');
  assert.equal(g.shareHostLlmForBots, true);
  g.startMatch('hostA', 1000);
  const bot = g.players.find((p) => !p.coachId);
  assert.equal(g.getPlayerLlmConfig(bot)?.apiKey, 'sk-host-a', 'Bot uses original host key while original host owns sharing');

  // Original host disconnects -> host transfers to guestB, sharing MUST turn OFF automatically!
  g.markHumanDisconnected('hostA', 2000);
  assert.equal(g.hostId, 'guestB');
  assert.equal(g.shareHostLlmForBots, false, 'Host transfer must disable shareHostLlmForBots');
  assert.equal(g.getPlayerLlmConfig(bot), null, 'Bot must NEVER automatically charge new host B');
  assert.equal(g.getPlayerLlmDisplayLabel(bot), '内置瞬算');

  // Returning to lobby and having new host B explicitly opt in works again
  g.returnToLobby('guestB');
  g.updateLobbySettings({ shareHostLlmForBots: true }, 'guestB');
  g.startMatch('guestB', 5000);
  const bot2 = g.players.find((p) => !p.coachId);
  assert.equal(g.getPlayerLlmConfig(bot2)?.apiKey, 'sk-guest-b', 'Only after explicit opt-in by new host may bots use B');
});

test('Audit P1: 8-seat slow votes never drop the 8th vote at deadline and hung LLMs fall back cleanly', async () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.updateLobbySettings({ totalPlayers: 8, duckCount: 2 }, 'h1');
  g.startMatch('h1', 1000);
  assert.equal(g.players.length, 8);

  const voteStart = 50000;
  g.startMeeting(g.players[0], 'bell', '', '红毯宴会厅', voteStart - 5000);
  g.phase = 'vote';
  g.phaseEndsAt = voteStart + 45000;

  // Simulate all 8 LLM votes arriving late (at t=34.9s, only 10.1s left before deadline; old stagger would drop 8th vote!)
  const fakeDecisions = g.players.map((p, idx) => ({
    playerId: p.id,
    targetName: idx < 5 ? g.players[1].name : 'skip',
    latencyMs: 34900,
    source: 'llm'
  }));
  g.meetingBrain.decideAllVotesParallel = async (_alive, _eng, onDecision) => {
    for (const d of fakeDecisions) onDecision?.(d);
    return fakeDecisions;
  };
  g.scheduleAIVotes(voteStart);
  await Promise.resolve();
  assert.equal(g.meeting.pendingVotes.size, 8, 'All 8 decided votes must enter authoritative pendingVotes immediately');

  // Jump straight to deadline (before staggered visual reveal timers finish)
  g.step(0.05, voteStart + 45000);
  assert.equal(g.phase, 'eject');
  assert.equal(g.ejectResult.voteBreakdown.length, 8, 'All 8 votes must be counted at settlement (zero dropped seats)');
  const seat2Total = g.ejectResult.voteTotals.find((v) => v.targetName === g.players[1].name);
  assert.equal(seat2Total?.count, 5, '5 votes for 2号 must all be tallied');

  // Second check: if LLM completely hangs and never resolves before deadline, deadline fallback fills all living AIs
  g.startMatch('h1', 100000);
  const voteStart2 = 150000;
  g.startMeeting(g.players[0], 'bell', '', '红毯宴会厅', voteStart2 - 5000);
  g.phase = 'vote';
  g.phaseEndsAt = voteStart2 + 45000;
  g.meetingBrain.decideAllVotesParallel = () => new Promise(() => {});
  g.scheduleAIVotes(voteStart2);
  g.step(0.05, voteStart2 + 45000);
  assert.equal(g.phase, 'eject');
  assert.equal(g.ejectResult.voteBreakdown.length, 8, 'Hung LLM deadline fallback must still tally all 8 living AIs');
});

test('Audit P1: Morphling disguise never leaks real seat ID to Good tactical prompt or options', async (t) => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '测试员' });
  g.startMatch('h1', 1000);
  const [good, morph, p3, p4, p5, p6] = g.players;
  good.role = 'sheriff';
  morph.role = 'morphling';
  p3.role = 'goose';
  p4.role = 'goose';
  p5.role = 'goose';
  p6.role = 'goose';

  const hall = ROOM_ANCHORS['红毯宴会厅'];
  const lib = ROOM_ANCHORS['古典图书馆'];
  good.x = hall.x; good.y = hall.y;
  morph.x = hall.x + 80; morph.y = hall.y;
  for (const other of [p3, p4, p5, p6]) { other.x = lib.x; other.y = lib.y; }

  // 2号 (morph) disguises as 3号 in front of 1号 (sheriff); 1号 suspects 3号 heavily (+70) and knows nothing about 2号!
  morph.morph = { targetId: p3.id, name: p3.name, color: p3.color, hat: p3.hat, expiresAt: 60000 };
  good.suspectScores.set(p3.name, 70);
  good.suspectScores.set(morph.name, -20);

  const now = 30000;
  const radar = buildSpatialRadar(good, g, now);
  const opts = buildTacticalOptions(good, g, radar, now);
  const joinedOptText = opts.map((o) => `${o.label} ${o.desc}`).join('\n');
  assert.ok(joinedOptText.includes(p3.name), `Options should refer to perceived identity ${p3.name}`);
  assert.equal(joinedOptText.includes(morph.name), false, `Options must NEVER leak Morphling real seat ${morph.name}`);
  const avoidOpt = opts.find((o) => o.action === 'avoid');
  assert.ok(avoidOpt, 'Sheriff should see avoid option using perceived suspect 3号');
  assert.equal(avoidOpt.targetId, morph.id, 'Physical action targetId still points to the entity standing in front');
  assert.equal(avoidOpt.targetName, p3.name);

  let capturedPrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    capturedPrompt = body.messages.map((m) => m.content).join('\n');
    return Response.json({ choices: [{ message: { content: '1|观察眼前的3号动向' } }] });
  });
  good.llmConfig = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-test' };
  triggerFastTacticalDecision(good, g, { kind: 'room_encounter', radar }, now);
  await new Promise((r) => setTimeout(r, 20));
  assert.ok(capturedPrompt.includes(`${p3.name}(`), `Tactical LLM prompt must show perceived ${p3.name}, got: ${capturedPrompt}`);
  assert.equal(capturedPrompt.includes(morph.name), false, `Tactical LLM prompt must NEVER leak real seat ${morph.name}`);
});

test('Audit P1: disabled Dodo bait never overrides eyewitness, and hard kill proof beats bait even when Dodo is enabled', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.updateLobbySettings({ enableSpecialRoles: false }, 'h1');
  g.startMatch('h1', 1000);
  const [good, killer, victim, p4, p5, p6] = g.players;
  good.role = 'goose';
  killer.role = 'duck';
  victim.role = 'goose';
  p4.role = 'goose';
  p5.role = 'goose';
  p6.role = 'goose';

  victim.alive = false;
  good.addClue(`我亲眼看见 ${killer.name} 在厨房一刀杀了 ${victim.name}！`, killer.name, 100, 15000, true);
  g.startMeeting(good, 'body', victim.name, '庄园厨房', 20000);
  g.meeting.transcript.push({
    speakerId: killer.id,
    speakerName: killer.name,
    text: '千万别投我，我路线记不清了，要投就投我吧！',
    time: 21000
  });
  const aliveOthers = g.players.filter((p) => p.alive && p.id !== good.id).map((p) => p.name);
  assert.equal(
    g.meetingBrain.decideLocalVote(good, g, aliveOthers),
    killer.name,
    'With Dodo disabled, bait phrase must NEVER override eyewitness vote'
  );

  // Even when Dodo IS enabled, 100-score eyewitness kill proof still beats bait talk (Dodo cannot kill!)
  g.enableSpecialRoles = true;
  g.enabledRoles.dodo = true;
  assert.equal(
    g.meetingBrain.decideLocalVote(good, g, aliveOthers),
    killer.name,
    'Even with Dodo enabled, eyewitness kill proof (>=95) must NOT be overridden by "千万别投我"'
  );
});

test('Audit P1: SSRF guard blocks DNS resolution to private/metadata IPs, 302 redirects to private hosts, and non-whitelisted hosts', async (t) => {
  // 1) DNS resolution to loopback / metadata / RFC1918 / IPv4-mapped IPv6 MUST be blocked
  for (const badIp of ['127.0.0.1', '169.254.169.254', '10.0.0.8', '192.168.1.1', '::1', '::ffff:127.0.0.1']) {
    await assert.rejects(
      () => resolveSafeHost('https://evil-rebind.example.com/v1', async () => [{ address: badIp, family: badIp.includes(':') ? 6 : 4 }]),
      /安全限制/,
      `DNS resolving to ${badIp} must be blocked`
    );
  }
  const safeRes = await resolveSafeHost('https://api.deepseek.com/v1', async () => [{ address: '104.18.2.3', family: 4 }]);
  assert.equal(safeRes.address, '104.18.2.3');

  // 2) HTTP 302 redirect to metadata IP must be blocked before following
  let callCount = 0;
  t.mock.method(globalThis, 'fetch', async (url) => {
    callCount++;
    assert.equal(String(url), 'https://api.deepseek.com/chat/completions');
    return new Response(null, { status: 302, headers: { location: 'http://169.254.169.254/latest/meta-data/' } });
  });
  await assert.rejects(
    () =>
      fastSingleCompletion(
        { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-test' },
        [{ role: 'user', content: 'hi' }],
        { timeoutMs: 2000 }
      ),
    /安全限制/
  );
  assert.equal(callCount, 1, 'Must never follow redirect to private/metadata host');

  // 3) Optional ALLOWED_LLM_HOSTS allowlist
  const prevAllow = process.env.ALLOWED_LLM_HOSTS;
  try {
    process.env.ALLOWED_LLM_HOSTS = 'api.deepseek.com,open.bigmodel.cn';
    assert.doesNotThrow(() => validateSafeBaseUrl('https://api.deepseek.com/v1'));
    assert.throws(() => validateSafeBaseUrl('https://evil.example.com/v1'), /白名单/);
  } finally {
    if (prevAllow === undefined) delete process.env.ALLOWED_LLM_HOSTS;
    else process.env.ALLOWED_LLM_HOSTS = prevAllow;
    setDnsLookupForTest(null);
  }
});

test('Audit UX: streaming speech never flashes self-confession, Fisher-Yates deals fairly, pure spectators see roam chats, and mid-match joiners stay spectators', async (t) => {
  // 1) Streaming speech consistency & honest local source when confession is replaced
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const morph = g.players[1];
  morph.role = 'morphling';
  morph.llmConfig = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-test' };
  g.startMeeting(g.players[0], 'bell', '', '红毯宴会厅', 10000);

  t.mock.method(globalThis, 'fetch', async () => {
    const enc = new TextEncoder();
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"心声：藏好身份\\n发言：我是"}}]}\n\n'));
        controller.enqueue(enc.encode('data: {"choices":[{"delta":{"content":"变形鸭。"}}]}\n\n'));
        controller.enqueue(enc.encode('data: [DONE]\n\n'));
        controller.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  });
  const partials = [];
  const res = await g.meetingBrain.generateSpeechStream(morph, g, (txt) => partials.push(txt));
  assert.equal(partials.some((p) => p.includes('我是变形鸭')), false, 'Live subtitle must NEVER flash raw self-confession');
  assert.equal(res.source, 'local', 'Fallback-replaced speech must honestly report source="local"');
  assert.equal(partials[partials.length - 1], res.speech, 'Final live subtitle must match stored transcript verbatim');

  // 2) Fisher-Yates unbiased Duck seat distribution across 3,000 deals (expected 500 per seat = 16.7%)
  const seatDuckHits = [0, 0, 0, 0, 0, 0];
  const dealEngine = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  dealEngine.registerHuman('h_deal', { name: '发牌机' });
  for (let i = 0; i < 3000; i++) {
    dealEngine.startMatch('h_deal', 1000 + i);
    const duckIdx = dealEngine.players.findIndex((p) => isDuckRole(p.role));
    seatDuckHits[duckIdx]++;
  }
  for (let s = 0; s < 6; s++) {
    assert.ok(
      seatDuckHits[s] >= 380 && seatDuckHits[s] <= 620,
      `Seat ${s + 1} duck frequency ${seatDuckHits[s]}/3000 should be near uniform 500 (got ${seatDuckHits.join(',')})`
    );
  }

  // 3) Pure spectators receive recent manor-wide roam chats while uninvolved living coaches still see 0
  const rm = new RoomManager({ defaultShareHostLlm: false });
  const { code } = rm.createRoom({ isPublic: true });
  rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} });
  rm.joinRoom(code, 'spec1', { readyState: 1, send() {}, close() {} });
  const eng = rm.getRoom(code).engine;
  eng.registerHuman('spec1', { spectator: true });
  eng.startMatch('coach1', 20000);
  eng.roamChatLog.push({
    id: 'rc_1',
    speakerId: eng.players[2].id,
    speakerName: eng.players[2].name,
    targetId: eng.players[3].id,
    targetName: eng.players[3].name,
    roomName: '庄园厨房',
    color: eng.players[2].color,
    intent: 'buddy_up',
    text: '一起去花房做任务吧',
    time: 21000
  });
  const specSnap = eng.getSnapshotFor('spec1', 22000);
  const coachSnap = eng.getSnapshotFor('coach1', 22000);
  assert.equal(specSnap.roamChats.length, 1, 'Pure spectator must see manor-wide roam chats');
  assert.equal(specSnap.roamChats[0].roomName, '庄园厨房');
  assert.equal(coachSnap.roamChats.length, 0, 'Uninvolved living coach retains fog-of-war roam chat filter');

  // 4) Brand-new mid-match joiner is registered as spectator and does NOT auto-take a seat on next match
  const midJoin = rm.joinRoom(code, 'late1', { readyState: 1, send() {}, close() {} });
  assert.equal(midJoin.ok, true);
  assert.equal(midJoin.human.spectator, true, 'Brand-new mid-match joiner must be registered with spectator=true');
  eng.returnToLobby('coach1');
  eng.startMatch('coach1', 30000);
  assert.equal(eng.players.some((p) => p.coachId === 'late1'), false, 'Mid-match joiner must stay spectator on next match until opting in');
});

test('Acceptance 1: coach and pure spectator watch the exact same Morphling disguise simultaneously + Round-Table POV replay keeps two "2号"', () => {
  const rm = new RoomManager({ defaultShareHostLlm: false });
  const { code } = rm.createRoom({ isPublic: true });
  rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} });
  rm.joinRoom(code, 'spec1', { readyState: 1, send() {}, close() {} });
  const g = rm.getRoom(code).engine;
  g.registerHuman('spec1', { spectator: true });
  g.startMatch('coach1', 1000);

  const [p1, p2, p3, morph, p5, p6] = g.players;
  p1.role = 'goose';
  p2.role = 'goose';
  p3.role = 'goose';
  morph.role = 'morphling';
  p5.role = 'goose';
  p6.role = 'goose';

  const hall = ROOM_ANCHORS['红毯宴会厅'];
  p1.x = hall.x; p1.y = hall.y;
  p2.x = hall.x + 90; p2.y = hall.y;
  morph.x = hall.x - 90; morph.y = hall.y;
  morph.morph = { targetId: p2.id, name: p2.name, color: p2.color, hat: p2.hat, expiresAt: 60000 };
  g.recordActionFrame(20000, 'twin_moment');

  const coachSnap = g.getSnapshotFor('coach1', 20000);
  const specSnap = g.getSnapshotFor('spec1', 20000);
  assert.equal(coachSnap.viewerMode, 'coach');
  assert.equal(specSnap.viewerMode, 'spectator');

  // Coach sees TWO visible "2号" with zero leak of who the real Morphling is
  const coachVisibleTwins = coachSnap.players.filter((p) => p.visible && p.name === p2.name);
  assert.equal(coachVisibleTwins.length, 2, 'Coach must see two visible "2号" simultaneously');
  assert.equal(coachSnap.players.some((p) => p.id === morph.id && p.visible), false, 'Coach must NOT see real morphling id while disguised');
  assert.equal(coachVisibleTwins.every((p) => p.roleId === 'unknown'), true);

  // Pure spectator simultaneously sees real morphling role + morphedAs="2号"
  const specMorph = specSnap.players.find((p) => p.id === morph.id);
  assert.equal(specMorph.roleId, 'morphling');
  assert.equal(specMorph.morphedAs, p2.name);

  // Entering Round Table: coach POV replay still shows TWO "2号" without revealing real Morphling!
  g.startMeeting(p1, 'bell', '', '红毯宴会厅', 25000);
  g.phase = 'discuss';
  const meetCoachSnap = g.getSnapshotFor('coach1', 26000);
  const meetSpecSnap = g.getSnapshotFor('spec1', 26000);
  assert.ok(Array.isArray(meetCoachSnap.coachReplay) && meetCoachSnap.coachReplay.length >= 1);
  const twinFrame = meetCoachSnap.coachReplay.find(
    (fr) => fr.visiblePlayers.filter((vp) => vp.name === p2.name).length === 2
  );
  assert.ok(twinFrame, 'Coach POV replay must preserve seeing two "2号"');
  assert.equal(JSON.stringify(twinFrame).includes(morph.name), false, 'Coach POV replay must NEVER leak real Morphling seat');
  assert.equal(meetSpecSnap.coachReplay, null, 'Coach POV replay is strictly scoped to living coach');
});

test('Acceptance 2: swallowed coach stays in coach mode with NO elimination choice, and resumes normally after rescue', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('coach1', { name: '小鹅教练' });
  g.startMatch('coach1', 1000);
  const [victim, peli, sheriff, p4, p5, p6] = g.players;
  victim.role = 'goose';
  peli.role = 'pelican';
  sheriff.role = 'sheriff';
  p4.role = 'duck';
  p5.role = 'goose';
  p6.role = 'goose';

  const hall = ROOM_ANCHORS['红毯宴会厅'];
  victim.x = hall.x; victim.y = hall.y;
  peli.x = hall.x + 25; peli.y = hall.y;
  sheriff.x = hall.x + 60; sheriff.y = hall.y;

  assert.equal(g.pelicanSwallow(peli, victim, 20000), true);
  assert.equal(victim.alive, true);
  assert.equal(victim.swallowedBy, peli.id);

  // While swallowed (still savable!), viewer stays 'coach' and elimChoicePending MUST be false!
  const bellySnap = g.getSnapshotFor('coach1', 20500);
  assert.equal(bellySnap.viewerMode, 'coach');
  assert.equal(bellySnap.elimChoicePending, false, 'Swallowed player must NOT trigger elimination choice');
  assert.equal(bellySnap.omniscient, false);

  // Sheriff kills Pelican -> victim pops out alive and continues normal coach experience!
  assert.equal(g.tryKill(sheriff, peli, 22000), true);
  assert.equal(victim.alive, true);
  assert.equal(victim.swallowedBy, null);
  const rescuedSnap = g.getSnapshotFor('coach1', 22500);
  assert.equal(rescuedSnap.viewerMode, 'coach');
  assert.equal(rescuedSnap.me.alive, true);
  assert.equal(g.sendCoachWhisper('coach1', '去拍铃开会', 22600).ok, true, 'Rescued coach keeps full whisper ability');
});

test('Acceptance 3: formal elimination defaults to "guess" mode, persists across disconnect/reconnect, and reveal is irreversible', () => {
  const rm = new RoomManager({ defaultShareHostLlm: false });
  const { code } = rm.createRoom({ isPublic: true });
  const j1 = rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} });
  const tok = j1.authToken;
  const g = rm.getRoom(code).engine;
  g.startMatch('coach1', 1000);
  const [p1, killer] = g.players;
  p1.role = 'goose';
  killer.role = 'duck';

  const hall = ROOM_ANCHORS['红毯宴会厅'];
  p1.x = hall.x; p1.y = hall.y;
  killer.x = hall.x + 20; killer.y = hall.y;
  assert.equal(g.tryKill(killer, p1, 20000), true);
  assert.equal(p1.alive, false);

  // Immediately after elimination: whispers closed, viewerMode='guess', elimChoicePending=true, zero roam coords/roles leaked!
  assert.equal(g.sendCoachWhisper('coach1', '远离2号', 20100).ok, false);
  const elimSnap = g.getSnapshotFor('coach1', 20200);
  assert.equal(elimSnap.viewerMode, 'guess');
  assert.equal(elimSnap.omniscient, false);
  assert.equal(elimSnap.elimChoicePending, true);
  assert.equal(elimSnap.players.every((p) => p.x === -9999 && !p.visible), true, 'Guess mode hides live roam coordinates');
  assert.equal(elimSnap.players.find((p) => p.id === killer.id).roleId, 'unknown', 'Guess mode hides killer role');
  assert.equal(g.filterEventFor({ type: 'kill', killerId: killer.id, x: 500, y: 500 }, 'coach1', 20200), null);

  // Coach chooses "继续猜" -> disconnects -> reconnects with authToken -> MUST still be 'guess' with ack persisted!
  assert.equal(g.choosePostElimMode('coach1', 'guess').ok, true);
  rm.leaveRoom('coach1', null, 21000);
  const rejoin = rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} }, { now: 22000, authToken: tok });
  assert.equal(rejoin.ok, true);
  const afterReconnSnap = g.getSnapshotFor('coach1', 22100);
  assert.equal(afterReconnSnap.viewerMode, 'guess', 'Guess mode must survive disconnect & reconnect');
  assert.equal(afterReconnSnap.elimChoicePending, false, 'Already-chosen guess dismissal must survive reconnect');
  assert.equal(afterReconnSnap.omniscient, false);

  // Can still hear public meeting transcript without role/thought spoilers
  g.startMeeting(killer, 'bell', '', '红毯宴会厅', 24000);
  g.meeting.transcript.push({ id: 't1', speakerId: killer.id, speakerName: killer.name, text: '我在画廊', thought: '装好人', roleName: '坏鸭' });
  const meetGuessSnap = g.getSnapshotFor('coach1', 24500);
  assert.equal(meetGuessSnap.meeting.transcript[0].text, '我在画廊');
  assert.equal(meetGuessSnap.meeting.transcript[0].thought, '', 'Guess mode hides private AI thoughts');
  assert.equal(meetGuessSnap.meeting.transcript[0].roleName, '', 'Guess mode hides speaker roles');

  // Anytime later, player clicks "揭晓身份，转为观战" -> unlocks full omniscient view and CANNOT revert!
  assert.equal(g.choosePostElimMode('coach1', 'reveal').ok, true);
  assert.equal(g.getViewerMode('coach1'), 'spectator');
  assert.equal(g.choosePostElimMode('coach1', 'guess').ok, false, 'Cannot revert to guess/coach after revealing');
  const revSnap = g.getSnapshotFor('coach1', 25000);
  assert.equal(revSnap.omniscient, true);
  assert.equal(revSnap.meeting.transcript[0].roleName, '坏鸭');
});

test('Acceptance 4: bounded Round-Table free debate handles zero-conflict straight-to-vote, early-speaker defense, 3-speech cap, and LLM timeout', async () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const [p1, p2, p3, p4, p5, p6] = g.players;

  // Case A: Quiet opening statements with NO accusation/question/contradiction -> straight to vote (0 follow-ups)
  g.startMeeting(p1, 'bell', '', '红毯宴会厅', 10000);
  g.phase = 'discuss';
  g.meeting.speakerIndex = g.meeting.speakerQueue.length;
  g.meeting.transcript = [
    { id: 's1', speakerId: p1.id, speakerName: p1.name, text: '我在宴会厅做任务，没异常。' },
    { id: 's2', speakerId: p2.id, speakerName: p2.name, text: '我在图书馆做任务，没异常。' }
  ];
  assert.equal(selectNextFollowUpSpeaker(g.meeting, g), null, 'No conflict/question -> zero follow-up');
  g.stepDiscussion(15000);
  assert.equal(g.phase, 'vote', 'Immediately enters vote when nobody follows up');
  g.clearVoteRevealTimers();

  // Case B: Early speaker 2号 gets accused by last speaker 5号 -> 2号 immediately gets follow-up #1; cap strictly stops at 3 & 1 per player!
  g.startMeeting(p2, 'body', p6.name, '古典图书馆', 20000);
  p6.alive = false;
  g.phase = 'discuss';
  g.meeting.speakerQueue = [p2.id, p1.id, p3.id, p4.id, p5.id];
  g.meeting.speakerIndex = g.meeting.speakerQueue.length;
  g.meeting.transcript = [
    { id: 'o1', speakerId: p2.id, speakerName: p2.name, text: '我到图书馆时人已经倒了。' },
    { id: 'o2', speakerId: p1.id, speakerName: p1.name, text: '我在厨房做任务。' },
    { id: 'o3', speakerId: p3.id, speakerName: p3.name, text: '我在画廊巡查。' },
    { id: 'o4', speakerId: p4.id, speakerName: p4.name, text: '我在后花园。' },
    { id: 'o5', speakerId: p5.id, speakerName: p5.name, text: '我看见2号从尸体边跑开，2号你刚去哪了？' }
  ];

  const pick1 = selectNextFollowUpSpeaker(g.meeting, g);
  assert.equal(pick1?.player.id, p2.id, 'Early speaker 2号 named by last speaker 5号 gets immediate reply floor');

  // Run 3 follow-ups (each pointing at another eligible seat) -> 4th MUST return null (hard cap = 3)!
  g.meeting.followUpSpokenIds.add(p2.id);
  g.meeting.followUpCount = 1;
  g.meeting.transcript.push({ id: 'f1', speakerId: p2.id, speakerName: p2.name, text: '5号你在撒谎，你刚才在哪？', isFollowUp: true });
  const pick2 = selectNextFollowUpSpeaker(g.meeting, g);
  assert.equal(pick2?.player.id, p5.id);
  g.meeting.followUpSpokenIds.add(p5.id);
  g.meeting.followUpCount = 2;
  g.meeting.transcript.push({ id: 'f2', speakerId: p5.id, speakerName: p5.name, text: '3号你刚在画廊能作证吗？', isFollowUp: true });
  const pick3 = selectNextFollowUpSpeaker(g.meeting, g);
  assert.equal(pick3?.player.id, p3.id);
  g.meeting.followUpSpokenIds.add(p3.id);
  g.meeting.followUpCount = MAX_FOLLOWUP_SPEECHES;
  g.meeting.transcript.push({ id: 'f3', speakerId: p3.id, speakerName: p3.name, text: '4号你怎么看？', isFollowUp: true });
  assert.equal(selectNextFollowUpSpeaker(g.meeting, g), null, 'Follow-up floor MUST stop strictly at 3 speeches');

  // Case C: LLM rejection/timeout on follow-up still cleanly transitions to vote!
  g.meeting.followUpCount = 2;
  g.meeting.followUpSpokenIds = new Set([p2.id, p5.id, p3.id]);
  g.meetingBrain.generateSpeechStream = async () => { throw new Error('timeout'); };
  g.stepDiscussion(30000);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(g.meeting.aiSpeakingBusy, false);
  assert.equal(g.meeting.followUpCount, 3);
  g.meeting.nextSpeakAt = 0;
  g.stepDiscussion(32000);
  assert.equal(g.phase, 'vote', 'After follow-up timeout & cap, meeting smoothly enters vote');
  g.clearVoteRevealTimers();
});

test('Acceptance 5: settlement fact-check verifies half-true co-travel testimony & vote-swing recap highlights only genuine swings', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const [p1, p2, p3, p4, p5, p6] = g.players;
  p1.role = 'goose'; p2.role = 'duck'; p3.role = 'goose'; p4.role = 'goose'; p5.role = 'goose'; p6.role = 'goose';

  const lib = ROOM_ANCHORS['古典图书馆'];
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  // 2号 & 6号 truly walked together in Library at 10s–16s...
  p2.x = lib.x; p2.y = lib.y;
  p6.x = lib.x + 60; p6.y = lib.y;
  g.recordActionFrame(11000);
  g.recordActionFrame(17000);
  // ...then separated at 22s: 2号 moved to Kitchen while 6号 stayed in Library!
  p2.x = kitchen.x; p2.y = kitchen.y;
  g.recordActionFrame(23000);

  g.startMeeting(p1, 'bell', '', '红毯宴会厅', 25000);
  // Pre-discussion leaning for p3 was 'skip' (no clues yet)
  assert.equal(g.meeting.preDiscussionVotes.get(p3.id), 'skip');
  g.meeting.transcript.push(
    { id: 'q1', speakerId: p2.id, speakerName: p2.name, color: p2.color, roleName: '坏鸭', text: '我和6号一直在一起，都在图书馆。', thought: '隐瞒去厨房那段' },
    { id: 'q2', speakerId: p1.id, speakerName: p1.name, color: p1.color, roleName: '平民', text: '我亲眼看见2号在厨房钻密道，全票投2号！', thought: '实锤' }
  );
  g.phase = 'vote';
  // p3 genuinely decides via local vote brain (recording provenance from 1号's accusation!), while p4 stays 'skip' (NOT a swing!)
  const p3AliveOthers = g.players.filter((p) => p.alive && p.id !== p3.id).map((p) => p.name);
  const p3Dec = g.meetingBrain.decideLocalVoteDetailed(p3, g, p3AliveOthers);
  if (p3Dec.reasonMeta) g.meeting.voteReasons.set(p3.id, p3Dec.reasonMeta);
  const p3Tgt = g.players.find((p) => p.name === p3Dec.targetName);
  g.castVote(p1.id, p2.id, 26000);
  g.castVote(p3.id, p3Tgt ? p3Tgt.id : 'skip', 26100);
  g.castVote(p4.id, 'skip', 26200);
  g.tallyVotesAndEject(27000);
  g.finishMatch('goose', '测试结算', 28000);

  const sum = g.summary;
  // 1) Fact-check exposes exact shared Library interval AND Kitchen/Library separation!
  const pairRec = sum.factCheck.pairCoTravel[1][`${p2.name}|${p6.name}`];
  assert.ok(pairRec, 'Co-travel record for 2号|6号 must exist');
  assert.equal(pairRec.shared[0].room, '古典图书馆');
  assert.equal(pairRec.split.roomA, '庄园厨房');
  assert.equal(pairRec.split.roomB, '古典图书馆');

  // 2) Vote-swing recap highlights ONLY voters whose vote genuinely changed, with recorded provenance!
  const swings = sum.meetings[0].voteSwings;
  const p3Swing = swings.find((s) => s.voterName === p3.name);
  assert.ok(p3Swing, '3号 genuinely swung from skip -> 2号');
  assert.equal(p3Swing.fromName, '弃票');
  assert.equal(p3Swing.toName, p2.name);
  assert.equal(p3Swing.catalyst?.kind, 'speech');
  assert.equal(p3Swing.catalyst?.speakerName, p1.name, 'Catalyst quote cites 1号 via recorded decision provenance');
  assert.equal(swings.some((s) => s.voterName === p4.name), false, '4号 did not change vote -> must NOT appear in swings');
});

test('Acceptance 6: verifiable commitments separate promise from outcome, loyal persona keeps door promise despite scream, and past distrust causes refusal', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const [req, loyalKeeper, flaker] = g.players;
  req.role = 'goose';
  loyalKeeper.role = 'goose';
  loyalKeeper.persona = '温和可靠，守约抱团护队友';
  flaker.role = 'goose';
  flaker.persona = '犀利带节奏，爱四处查案';

  assert.equal(getPersonaTraits(loyalKeeper).loyal, true);
  const lib = ROOM_ANCHORS['古典图书馆'];
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  req.x = lib.x; req.y = lib.y;
  loyalKeeper.x = lib.x + 40; loyalKeeper.y = lib.y;
  flaker.x = lib.x + 50; flaker.y = lib.y;

  // 1) Loyal keeper promises "在门口等我" -> hears distant scream -> STILL stays faithful and keeps promise!
  const cmKept = g.createCommitment(req, loyalKeeper, 'wait_at_door', '古典图书馆', 10000);
  assert.equal(cmKept.status, 'active');
  loyalKeeper.ai.heardSound = { x: kitchen.x, y: kitchen.y, roomName: '庄园厨房', at: 11000, expiresAt: 19000 };
  stepAIRoam(loyalKeeper, g, 0.05, 11500);
  assert.ok(loyalKeeper.statusText.includes('留下守约'), `Loyal keeper should hold promise despite scream, got: ${loyalKeeper.statusText}`);
  g.stepCommitments(18500);
  assert.equal(cmKept.status, 'kept', 'Staying in room fulfills commitment as kept');

  // 2) Flaker promises "你做任务，我放风" -> leaves to Kitchen -> marked BROKEN & loses credibility -> next round partner refuses!
  const cmBroken = g.createCommitment(req, flaker, 'escort_task', '古典图书馆', 20000);
  flaker.x = kitchen.x; flaker.y = kitchen.y;
  g.stepCommitments(22000);
  assert.equal(cmBroken.status, 'broken', 'Leaving partner room marks commitment as broken');
  assert.ok((flaker.ai.credibility || 0) <= -20, 'Breaking promise reduces credibility');
  assert.ok((req.ai.relationScores?.get(flaker.name) || 0) <= -20, 'Requester records distrust toward promise-breaker');

  const replyOpts = buildReplyOptions(req, { fromName: flaker.name, intent: 'buddy_up', text: '一起走吧' }, '古典图书馆', g);
  assert.equal(replyOpts[0].stance, 'refuse', 'Distrusted / low-credibility partner is politely refused first');
});

test('Audit2 Fix 1: coach replay last frame matches exact pre-report view (lightsOut, door locks, visible corpse, disguised 3号, distant 4号 hidden)', () => {
  const rm = new RoomManager({ defaultShareHostLlm: false });
  const { code } = rm.createRoom({ isPublic: true });
  rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} });
  rm.joinRoom(code, 'spec1', { readyState: 1, send() {}, close() {} });
  const g = rm.getRoom(code).engine;
  g.registerHuman('spec1', { spectator: true });
  g.startMatch('coach1', 1000);
  const [p1, morph2, p3, p4, p5, p6] = g.players;
  p1.role = 'goose';
  morph2.role = 'morphling';
  p3.role = 'goose';
  p4.role = 'goose';
  p5.role = 'goose';
  p6.role = 'goose';

  const hall = ROOM_ANCHORS['红毯宴会厅'];
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  const obs = ROOM_ANCHORS['星空观象台'];
  // 1号 & disguised 2号(as 3号) stand close in Dining Hall during Lights Out; 3号/4号/5号/6号 far away!
  p1.x = hall.x; p1.y = hall.y;
  morph2.x = hall.x + 70; morph2.y = hall.y;
  p3.x = obs.x; p3.y = obs.y;
  p4.x = kitchen.x; p4.y = kitchen.y;
  p5.x = obs.x; p5.y = obs.y;
  p6.x = hall.x + 55; p6.y = hall.y + 30;
  p6.alive = false;
  g.bodies.push({ id: 'b_6', victimId: p6.id, victimName: p6.name, x: p6.x, y: p6.y, roomName: '红毯宴会厅', color: p6.color });
  g.lightsOut = true;
  g.lightsOutAt = 20000;
  g.doorLocks.set(DOORS[0].id, 40000);
  morph2.morph = { targetId: p3.id, name: p3.name, color: p3.color, hat: p3.hat, expiresAt: 50000 };

  // Snapshot exact pre-report coach view and spectator view
  const preCoach = g.getSnapshotFor('coach1', 25000);
  const preSpec = g.getSnapshotFor('spec1', 25000);
  const preCoachVisNames = preCoach.players.filter((p) => p.visible).map((p) => p.name).sort();
  assert.deepEqual(preCoachVisNames, ['1号', '3号'], 'Pre-report coach sees ONLY 1号 and disguised 3号');
  assert.equal(preCoach.lightsOut, true);
  assert.equal(preCoach.closedDoors.length, 1);
  assert.equal(preCoach.bodies.length, 1);
  assert.equal(preSpec.players.find((p) => p.id === morph2.id).roleId, 'morphling', 'Pure spectator still sees real Morphling');

  // Trigger report -> startMeeting clears lights, locks, corpses, morph — replay last frame MUST still match pre-report view!
  g.reportBody(p1, g.bodies[0], 25100);
  g.phase = 'discuss';
  const meetCoach = g.getSnapshotFor('coach1', 26000);
  const lastFrame = meetCoach.coachReplay.at(-1);
  assert.ok(lastFrame, 'Coach replay must exist during meeting');
  assert.equal(lastFrame.lightsOut, true, 'Replay last frame must keep lightsOut=true');
  assert.equal(lastFrame.closedDoors.length, 1, 'Replay last frame must keep locked door');
  assert.equal(lastFrame.visibleBodies.length, 1, 'Replay last frame must keep visible corpse');
  assert.deepEqual(
    lastFrame.visiblePlayers.map((vp) => vp.name).sort(),
    preCoachVisNames,
    'Replay last frame must show exact same visible seats (1号 and disguised 3号, NEVER 2号 or far 4号)'
  );
  assert.equal(lastFrame.visiblePlayers.some((vp) => vp.name === '2号' || vp.name === '4号'), false);
});

test('Audit2 Fix 2: guess-mode roster stays invariant across morph/demorph (never shows duplicate 3号), survives reconnect, and blocks secret events', () => {
  const rm = new RoomManager({ defaultShareHostLlm: false });
  const { code } = rm.createRoom({ isPublic: true });
  const j1 = rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} });
  const g = rm.getRoom(code).engine;
  g.startMatch('coach1', 1000);
  const [p1, morph2, p3, p4, p5, p6] = g.players;
  p1.role = 'goose';
  morph2.role = 'morphling';
  p3.role = 'goose';
  p4.role = 'pelican';
  p5.role = 'sheriff';
  p6.role = 'goose';

  // Formally eliminate p1 and choose "继续猜"
  p1.alive = false;
  assert.equal(g.choosePostElimMode('coach1', 'guess').ok, true);

  const rosterSig = (snap) =>
    snap.players.map((p) => `${p.id}|${p.name}|${p.color}|${p.hat}|${p.morphedAs}`).join(';');

  const snapBefore = g.getSnapshotFor('coach1', 20000);
  morph2.morph = { targetId: p3.id, name: p3.name, color: p3.color, hat: p3.hat, expiresAt: 40000 };
  const snapDuring = g.getSnapshotFor('coach1', 25000);
  morph2.morph = null;
  const snapAfter = g.getSnapshotFor('coach1', 42000);

  assert.equal(snapDuring.players.filter((p) => p.name === '3号').length, 1, 'Guess mode must NEVER show two 3号 during morph');
  assert.equal(snapDuring.players.length, snapBefore.players.length);
  assert.equal(rosterSig(snapBefore), rosterSig(snapDuring), 'Guess roster before & during morph must be identical');
  assert.equal(rosterSig(snapDuring), rosterSig(snapAfter), 'Guess roster during & after morph must be identical');
  assert.equal(g.filterEventFor({ type: 'morph_fx', playerId: morph2.id, disguisedAs: '3号', x: 500, y: 500 }, 'coach1', 25000), null);
  assert.deepEqual(g.filterEventFor({ type: 'lights_out', by: morph2.name }, 'coach1', 25000), { type: 'lights_out' });

  // Disconnect + reconnect keeps guess mode; reveal unlocks omniscient & cannot revert
  rm.leaveRoom('coach1', null, 43000);
  assert.equal(rm.joinRoom(code, 'coach1', { readyState: 1, send() {}, close() {} }, { now: 44000, authToken: j1.authToken }).ok, true);
  assert.equal(g.getViewerMode('coach1'), 'guess');
  assert.equal(g.choosePostElimMode('coach1', 'reveal').ok, true);
  assert.equal(g.getViewerMode('coach1'), 'spectator');
  assert.equal(g.choosePostElimMode('coach1', 'guess').ok, false);

  // Separate check: Pelican-swallowed and rescued coach keeps original coach seat
  g.startMatch('coach1', 60000);
  const [c1, peli, sh, duck4] = g.players;
  c1.role = 'goose'; peli.role = 'pelican'; sh.role = 'sheriff'; duck4.role = 'duck';
  const hall = ROOM_ANCHORS['红毯宴会厅'];
  c1.x = hall.x; c1.y = hall.y; peli.x = hall.x + 20; peli.y = hall.y; sh.x = hall.x + 40; sh.y = hall.y;
  assert.equal(g.pelicanSwallow(peli, c1, 80000), true);
  assert.equal(g.getViewerMode('coach1'), 'coach');
  assert.equal(g.tryKill(sh, peli, 81000), true);
  assert.equal(c1.alive, true);
  assert.equal(c1.swallowedBy, null);
  assert.equal(g.getViewerMode('coach1'), 'coach');
});

test('Audit2 Fix 3: loyal keeper holds room over existing goto/scream until expiry, and 3rd-party power fix ends promise early without trust credit', () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const [req, loyalKeeper, helper3, p4] = g.players;
  req.role = 'goose';
  loyalKeeper.role = 'goose';
  loyalKeeper.persona = '温和可靠，守约抱团护队友';
  helper3.role = 'goose';
  p4.role = 'duck';

  const lib = ROOM_ANCHORS['古典图书馆'];
  const kitchen = ROOM_ANCHORS['庄园厨房'];
  const flower = ROOM_ANCHORS['玻璃花房'];
  const elec = ROOM_ANCHORS['配电室'];
  req.x = lib.x; req.y = lib.y;
  loyalKeeper.x = lib.x + 35; loyalKeeper.y = lib.y;

  // Give loyalKeeper BOTH an existing ordinary goto tactical order AND a nearby scream!
  loyalKeeper.ai.tactical = { action: 'goto', roomName: '玻璃花房', expiresAt: 30000, lastAskedAt: 9000, fromWhisper: false };
  loyalKeeper.ai.heardSound = { x: kitchen.x, y: kitchen.y, roomName: '庄园厨房', at: 10500, expiresAt: 22000 };
  const cmDoor = g.createCommitment(req, loyalKeeper, 'wait_at_door', '古典图书馆', 10000);

  // Step multiple ticks while commitment is active -> loyalKeeper MUST physically stay in 古典图书馆!
  for (let t = 10500; t <= 16500; t += 500) {
    stepAIRoam(loyalKeeper, g, 0.2, t);
    assert.equal(getRoomAt(loyalKeeper.x, loyalKeeper.y).name, '古典图书馆', `At t=${t}, loyal keeper must stay in 古典图书馆`);
  }
  g.stepCommitments(18500);
  assert.equal(cmDoor.status, 'kept');

  // After commitment finishes, loyalKeeper resumes normal movement toward goto target (leaves or moves toward 玻璃花房)
  loyalKeeper.ai.heardSound = null;
  loyalKeeper.ai.tactical = { action: 'goto', roomName: '玻璃花房', expiresAt: 40000, lastAskedAt: 18500, fromWhisper: false };
  const xBefore = loyalKeeper.x;
  const yBefore = loyalKeeper.y;
  stepAIRoam(loyalKeeper, g, 0.25, 19000);
  assert.ok(dist2D(loyalKeeper.x, loyalKeeper.y, xBefore, yBefore) > 5, 'After promise expires, normal movement resumes');

  // Power-fix Scenario B: pair agrees "一起去修电" in 玻璃花房 and NEVER moves; 3rd player helper3 fixes power -> ended_early, 0 trust!
  req.x = flower.x; req.y = flower.y;
  loyalKeeper.x = flower.x + 30; loyalKeeper.y = flower.y;
  helper3.x = elec.x; helper3.y = elec.y;
  g.lightsOut = true;
  g.lightsOutAt = 30000;
  const relBefore = req.ai.relationScores?.get(loyalKeeper.name) || 0;
  const cluesBefore = req.clues.length;
  const tlBefore = g.matchTimeline.length;
  const cmThirdParty = g.createCommitment(req, loyalKeeper, 'fix_power_together', '玻璃花房', 30100);
  g.stepCommitments(30500);
  // 3rd player fixes power while req & loyalKeeper never moved
  g.progressPowerFix(helper3, 2.5, 31000);
  g.stepCommitments(31100);
  assert.equal(cmThirdParty.status, 'ended_early', '3rd-party power fix must mark untouched pair as ended_early');
  assert.equal(req.ai.relationScores?.get(loyalKeeper.name) || 0, relBefore, 'No trust bonus when 3rd party fixed power');
  assert.equal(req.clues.slice(cluesBefore).some((c) => c.text.includes('守约一起修好')), false, 'No kept-promise clue on 3rd-party fix');
  assert.equal(g.matchTimeline.slice(tlBefore).some((e) => e.kind === 'commitment' && e.icon === '🤝'), false, 'No 🤝 timeline highlight on 3rd-party fix');

  // Power-fix Scenario A: pair actually travels to 配电室 & participates -> kept + trust bonus!
  g.lightsOut = true;
  g.lightsOutAt = 40000;
  req.x = flower.x; req.y = flower.y;
  loyalKeeper.x = flower.x + 30; loyalKeeper.y = flower.y;
  const cmReal = g.createCommitment(req, loyalKeeper, 'fix_power_together', '玻璃花房', 40100);
  req.x = elec.x; req.y = elec.y;
  loyalKeeper.x = elec.x + 25; loyalKeeper.y = elec.y;
  g.stepCommitments(41000);
  g.progressPowerFix(req, 2.5, 41500);
  g.stepCommitments(41600);
  assert.equal(cmReal.status, 'kept', 'Both actually arriving/fixing power earns kept status');
  assert.equal((req.ai.relationScores?.get(loyalKeeper.name) || 0) - relBefore, 20, 'Real joint repair grants +20 trust');
});

test('Audit2 Fix 4: vote-swing recap never falsely blames unrelated accuser or "别投2号" whisper, and labels LLM initial leanings as rule_estimate', async () => {
  const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g.registerHuman('h1', { name: '房主' });
  g.startMatch('h1', 1000);
  const [pA, p2, pB, pC, pD, pE] = g.players;
  pA.role = 'goose'; p2.role = 'duck'; pB.role = 'goose'; pC.role = 'goose'; pD.role = 'goose'; pE.role = 'goose';
  // Give pB an LLM config so its pre-discussion leaning is marked 'rule_estimate'
  pB.llmConfig = { enabled: true, baseUrl: 'https://api.deepseek.com', model: 'deepseek-flash', apiKey: 'sk-test' };

  g.startMeeting(pA, 'bell', '', '红毯宴会厅', 20000);
  assert.equal(g.meeting.preDiscussionSources.get(pB.id), 'rule_estimate', 'LLM seat initial leaning must be labeled rule_estimate');
  assert.equal(g.meeting.preDiscussionSources.get(pC.id), 'local_rule', 'Built-in AI seat uses local_rule');

  // Force initial leanings to 3号 (pB) and skip (pC, pD)
  g.meeting.preDiscussionVotes.set(pB.id, p3Name(pB, pC));
  g.meeting.preDiscussionVotes.set(pC.id, 'skip');
  g.meeting.preDiscussionVotes.set(pD.id, 'skip');

  // pA accuses 2号 in transcript
  g.meeting.transcript.push({
    id: 'acc_2',
    speakerId: pA.id,
    speakerName: pA.name,
    color: pA.color,
    roleName: '平民',
    text: '我怀疑2号刚才动线不对，建议投2号！',
    thought: '试探'
  });

  // Case 1 (pB): votes 2号 with NO causal link to pA (llm_unlinked) -> catalyst MUST be null, pA only in relatedSpeeches!
  g.meeting.voteReasons.set(pB.id, { kind: 'llm_unlinked', llmReason: '综合个人判断投2号' });
  // Case 2 (pC): executes coach whisper "投2号" -> catalyst MUST attribute coach_whisper!
  pC.coachWhisper = { text: '投2号', at: 20500, scope: 'meeting' };
  g.meeting.voteReasons.set(pC.id, { kind: 'coach_whisper', text: '投2号', mode: 'push', targetName: p2.name });
  // Case 3 (pD): has coach whisper "别投2号" yet votes 2号 -> MUST NEVER attribute "别投2号" as causing a vote FOR 2号!
  pD.coachWhisper = { text: '别投2号', at: 20500, scope: 'meeting' };

  g.phase = 'vote';
  g.castVote(pB.id, p2.id, 21000);
  g.castVote(pC.id, p2.id, 21100);
  g.castVote(pD.id, p2.id, 21200);
  g.tallyVotesAndEject(22000);
  g.finishMatch('goose', '复盘测试', 23000);

  const swings = g.summary.meetings[0].voteSwings;
  const swB = swings.find((s) => s.voterName === pB.name);
  assert.ok(swB);
  assert.equal(swB.preSource, 'rule_estimate');
  assert.equal(swB.catalyst, null, 'Unlinked vote must NOT falsely attribute accusation from A as cause');
  assert.equal(swB.relatedSpeeches?.[0]?.speakerName, pA.name, 'Related speech may appear neutrally for viewer fact-check');

  const swC = swings.find((s) => s.voterName === pC.name);
  assert.ok(swC);
  assert.equal(swC.catalyst?.kind, 'coach_whisper', 'Executed "投2号" whisper must be attributed');
  assert.equal(swC.catalyst?.text, '投2号');

  const swD = swings.find((s) => s.voterName === pD.name);
  assert.ok(swD);
  assert.equal(swD.catalyst, null, '"别投2号" whisper must NEVER be attributed as causing a vote FOR 2号');

  function p3Name(_b, c) {
    return c.name;
  }
});

test('Opt 1: Round-table prefetch streams safe sentences on handoff, prepares next speaker during read window, invalidates on whisper & lobby reset', async (t) => {
  const enc = new TextEncoder();
  const makeManualSse = () => {
    let ctrl;
    const stream = new ReadableStream({
      start(c) {
        ctrl = c;
      }
    });
    return {
      response: new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } }),
      pushDelta(text) {
        ctrl.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`));
      },
      pushDone() {
        ctrl.enqueue(enc.encode('data: [DONE]\n\n'));
      },
      close() {
        try {
          ctrl.close();
        } catch {
          // ignore
        }
      }
    };
  };

  const requests = [];
  const timeline = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    const userPrompt = body.messages?.[1]?.content || '';
    const who = userPrompt.match(/【我是谁】(\d+号)/)?.[1] || 'unknown';
    const handle = makeManualSse();
    requests.push({ who, userPrompt, signal: options.signal, handle });
    timeline.push(`req:${who}`);
    return handle.response;
  });

  const events = [];
  const g = new ManorGameEngine((ev) => {
    events.push(ev);
    if (ev.type === 'meeting_speech') timeline.push(`archived:${ev.speakerName}`);
  }, { shareHostLlmForBots: true });
  g.registerHuman('h1', {
    name: '教练1',
    llmConfig: { enabled: true, apiKey: 'sk-opt1', baseUrl: 'http://fixture.invalid', model: 'm-opt1' }
  });
  g.registerHuman('h2', {
    name: '教练2',
    llmConfig: { enabled: true, apiKey: 'sk-opt1', baseUrl: 'http://fixture.invalid', model: 'm-opt1' }
  });
  g.startMatch('h1', 1000);
  const [p1, p2, p3, p4] = g.players;
  p1.role = 'duck';
  p2.role = 'goose';
  p3.role = 'goose';
  p4.role = 'goose';

  g.startMeeting(p1, 'bell', '', '红毯宴会厅', 20000);
  assert.equal(requests.length, 1, 'Alert phase prefetches only 1st speaker');
  assert.equal(requests[0].who, p1.name);

  // Feed private thought + safe public sentence + self-confession BEFORE speaker slot opens
  requests[0].handle.pushDelta('心声：我是坏鸭先编红毯路线\n');
  requests[0].handle.pushDelta('发言：我在红毯宴会厅做任务。');
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(g.meeting.liveSpeech, null, 'Safe sentence must NOT leak before speaker slot opens');

  // Open discussion slot: safe sentence appears IMMEDIATELY before [DONE]!
  g.phase = 'discuss';
  g.stepDiscussion(23000);
  assert.equal(g.meeting.liveSpeech?.speakerId, p1.id);
  assert.equal(g.meeting.liveSpeech?.text, '我在红毯宴会厅做任务。', 'Pre-fetched safe sentence shows before [DONE]');
  assert.ok(!g.meeting.liveSpeech.text.includes('心声'), 'Private thought never appears on viewer live subtitle');

  // Self-confession appended later must stay filtered out
  requests[0].handle.pushDelta('其实我是坏鸭。');
  requests[0].handle.pushDone();
  await new Promise((r) => setTimeout(r, 25));

  assert.equal(g.meeting.transcript.length, 1, '1st speaker archived cleanly');
  assert.ok(p1.ai.strategyNotes?.includes('[第1轮] 我是坏鸭先编红毯路线'));
  assert.equal(g.meeting.transcript[0].text, '我在红毯宴会厅做任务。', 'Filtered self-confession never enters archive');
  assert.ok(g.meeting.nextSpeakAt > Date.now() - 500, 'Reading window preserved after 1st speech');

  // Verify strict event order: prev archived -> next requested (containing prev final speech) -> reading window ends
  assert.equal(requests.length, 2, '2nd speaker started preparing during reading window');
  assert.equal(requests[1].who, p2.name);
  assert.ok(requests[1].userPrompt.includes('我在红毯宴会厅做任务。'), 'Next speaker prompt includes previous final speech');
  const idxArch1 = timeline.indexOf(`archived:${p1.name}`);
  const idxReq2 = timeline.indexOf(`req:${p2.name}`);
  assert.ok(idxArch1 >= 0 && idxReq2 > idxArch1, 'Next request fires right after previous speech is archived');

  // Send a new coach whisper to p2 during reading window -> old prefetch aborts & invalidates, new one includes whisper!
  const oldReq2Signal = requests[1].signal;
  assert.equal(g.sendCoachWhisper(p2.id, '重点盯防1号路线', 24000).ok, true);
  assert.equal(oldReq2Signal.aborted, true, 'Old prefetch aborted when new whisper arrives');
  assert.equal(requests.length, 3, 'New prefetch issued with coach whisper');
  assert.equal(requests[2].who, p2.name);
  assert.ok(requests[2].userPrompt.includes('重点盯防1号路线'), 'New prefetch carries updated coach whisper');

  // End reading window -> p2 speaks using the single new whisper request (no extra 4th request)
  timeline.push('read_window_ended');
  const readEndIdx = timeline.indexOf('read_window_ended');
  assert.ok(idxReq2 < readEndIdx, 'Prefetch occurred strictly before reading window ended');
  g.stepDiscussion(g.meeting.nextSpeakAt + 50);
  assert.equal(requests.length, 3, 'Handoff reuses valid prefetch without issuing duplicate request');
  requests[2].handle.pushDelta('心声：按密令核对1号\n发言：我走图书馆，建议重点核实1号在红毯宴会厅的动向。');
  requests[2].handle.pushDone();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(g.meeting.transcript.length, 2);
  assert.ok(g.meeting.transcript[1].text.includes('1号'));

  // Mid-speech returnToLobby + rematch: late stale stream from old match must NEVER mutate new match!
  assert.equal(requests.length, 4, '3rd speaker prefetched during p2 reading window');
  const staleReq3 = requests[3];
  g.stepDiscussion(g.meeting.nextSpeakAt + 50);
  g.returnToLobby('h1');
  assert.equal(staleReq3.signal.aborted, true, 'returnToLobby aborts in-flight prefetch');
  g.startMatch('h1', 50000);
  g.startMeeting(g.players[0], 'bell', '', '红毯宴会厅', 60000);
  g.phase = 'discuss';
  staleReq3.handle.pushDelta('发言：这是旧局幽灵字幕。');
  staleReq3.handle.pushDone();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(g.meeting.transcript.length, 0, 'Late old-match reply must NEVER pollute new match transcript');
  assert.equal(g.meeting.liveSpeech, null, 'Late old-match reply must NEVER pollute new match liveSpeech');
  for (const r of requests) r.handle.close();
});

test('Opt 2: Coach whisper preempts hung patrol request, executes explicit button locally without LLM, routes nuanced text to LLM & drops stale replies', async (t) => {
  const deferreds = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    return new Promise((resolve) => {
      deferreds.push({
        prompt: body.messages?.[1]?.content || '',
        resolve: (text) => resolve(Response.json({ choices: [{ message: { content: text } }] }))
      });
    });
  });

  // Part A: Hang routine patrol request -> click explicit button "专心做任务" -> executes immediately with 0 extra LLM calls
  const g1 = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
  g1.registerHuman('c1', {
    name: '教练A',
    llmConfig: { enabled: true, apiKey: 'sk-opt2', baseUrl: 'http://fixture.invalid', model: 'm-opt2' }
  });
  g1.startMatch('c1', 1000);
  const p = g1.players[0];
  p.role = 'goose';
  p.ai.tactical.lastAskedAt = 0;
  // Keep other AIs in another room so roam chat does not trigger unrelated LLM calls during patrol test
  const farRoom = ROOM_ANCHORS['配电室'];
  for (let i = 1; i < g1.players.length; i++) {
    g1.players[i].x = farRoom.x;
    g1.players[i].y = farRoom.y;
  }

  // Trigger hung routine patrol LLM
  stepAIRoam(p, g1, 0.05, 25000);
  assert.equal(deferreds.length, 1, 'Routine patrol request started and is currently hung');
  assert.equal(p.ai.tactical.busy, true);

  // Send explicit button whisper while patrol is STILL hung!
  const wRes = g1.sendCoachWhisper(p.id, '专心做任务', 25100);
  assert.equal(wRes.ok, true);
  assert.equal(p.whispersLeft, 0, 'Whisper quota deducted exactly once');
  stepAIRoam(p, g1, 0.05, 25150);
  assert.equal(deferreds.length, 1, 'Explicit "专心做任务" button must NOT fire an extra LLM call');
  assert.equal(p.ai.tactical.action, 'do_task', 'AI immediately enters do_task on next roam tick');
  assert.equal(p.ai.tactical.fromWhisper, true);
  assert.ok(p.coachWhisper.ack.includes('专心做任务'), 'Whisper receipt matches actual action');

  // Releasing the old hung patrol later must NOT overwrite the whisper order
  deferreds[0].resolve('选 2：随便逛逛');
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(p.ai.tactical.action, 'do_task', 'Late patrol reply cannot overwrite whisper action');

  // Part B: Nuanced free-text whisper "我怀疑 3 号，找机会观察" preempts hung patrol & sends to LLM; both arrival orders apply ONLY new decision
  for (const oldArrivesFirst of [true, false]) {
    deferreds.length = 0;
    const g2 = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
    g2.registerHuman('c2', {
      name: '教练B',
      llmConfig: { enabled: true, apiKey: 'sk-opt2', baseUrl: 'http://fixture.invalid', model: 'm-opt2' }
    });
    g2.startMatch('c2', 1000);
    const p2 = g2.players[0];
    p2.role = 'goose';
    p2.ai.tactical.lastAskedAt = 0;
    for (let i = 1; i < g2.players.length; i++) {
      g2.players[i].x = farRoom.x;
      g2.players[i].y = farRoom.y;
    }

    stepAIRoam(p2, g2, 0.05, 25000);
    assert.equal(deferreds.length, 1, 'Old patrol request hung');

    assert.equal(g2.sendCoachWhisper(p2.id, '我怀疑 3 号，找机会观察', 25100).ok, true);
    stepAIRoam(p2, g2, 0.05, 25150);
    assert.equal(deferreds.length, 2, 'Nuanced whisper preempts hung patrol and calls LLM');
    assert.ok(deferreds[1].prompt.includes('我怀疑 3 号，找机会观察'));

    if (oldArrivesFirst) {
      deferreds[0].resolve('选 2：旧巡逻乱逛');
      await new Promise((r) => setTimeout(r, 15));
      assert.notEqual(p2.lastDecision?.reason, '旧巡逻乱逛', 'Old patrol arriving first must be ignored');
      deferreds[1].resolve('选 1：盯住3号动向');
      await new Promise((r) => setTimeout(r, 15));
    } else {
      deferreds[1].resolve('选 1：盯住3号动向');
      await new Promise((r) => setTimeout(r, 15));
      deferreds[0].resolve('选 2：旧巡逻乱逛');
      await new Promise((r) => setTimeout(r, 15));
    }
    assert.equal(p2.lastDecision?.reason, '盯住3号动向', `Order oldFirst=${oldArrivesFirst}: only whisper decision applies`);
    assert.ok(p2.coachWhisper.ack.includes('盯住3号动向'), 'Receipt matches final applied whisper decision');
  }

  // Part C: State changes (death, swallowed, meeting) must reject in-flight replies!
  for (const stateChange of ['death', 'swallowed', 'meeting']) {
    deferreds.length = 0;
    const g3 = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
    g3.registerHuman('c3', {
      name: '教练C',
      llmConfig: { enabled: true, apiKey: 'sk-opt2', baseUrl: 'http://fixture.invalid', model: 'm-opt2' }
    });
    g3.startMatch('c3', 1000);
    const p3 = g3.players[0];
    p3.role = 'goose';
    p3.ai.tactical.lastAskedAt = 0;
    for (let i = 1; i < g3.players.length; i++) {
      g3.players[i].x = farRoom.x;
      g3.players[i].y = farRoom.y;
    }
    assert.equal(g3.sendCoachWhisper(p3.id, '我怀疑 3 号，找机会观察', 25000).ok, true);
    stepAIRoam(p3, g3, 0.05, 25050);
    assert.equal(deferreds.length, 1);

    const prevAction = p3.ai.tactical.action;
    if (stateChange === 'death') p3.alive = false;
    else if (stateChange === 'swallowed') p3.swallowedBy = g3.players[1].id;
    else g3.startMeeting(g3.players[1], 'bell', '', '红毯宴会厅', 26000);

    deferreds[0].resolve('选 1：过期回复不应生效');
    await new Promise((r) => setTimeout(r, 15));
    assert.equal(p3.ai.tactical.action, prevAction, `Stale reply after ${stateChange} must NOT trigger action`);
    assert.notEqual(p3.lastDecision?.reason, '过期回复不应生效');
  }
});

test('Opt 3: streamChatCompletion returns immediately on [DONE] with open socket, handles split [DONE], split UTF-8, clean EOF, timeout & ignores post-[DONE] noise', async (t) => {
  const enc = new TextEncoder();
  const cfg = { enabled: true, apiKey: 'sk-opt3', baseUrl: 'http://fixture.invalid', model: 'm-opt3' };
  let nextStreamFactory = null;
  t.mock.method(globalThis, 'fetch', async (_url, options) => nextStreamFactory(options.signal));

  // 1. Two chunks + [DONE] while keeping socket OPEN + trailing noise & old timeout timer after [DONE]
  let openCtrl;
  nextStreamFactory = () => {
    const stream = new ReadableStream({
      start(c) {
        openCtrl = c;
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '第一句正文。' } }] })}\n\n`));
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '第二句正文。' } }] })}\n\n`));
        c.enqueue(enc.encode('data: [DONE]\n\n'));
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const deltas = [];
  const res1 = await streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], {
    timeoutMs: 120,
    onDelta: (d) => deltas.push(d)
  });
  assert.equal(res1.content, '第一句正文。第二句正文。', 'Returns immediately upon [DONE] while stream stays open');
  assert.deepEqual(deltas, ['第一句正文。', '第二句正文。']);
  // Push extra data after [DONE] and wait past old timeoutMs: must NOT call onDelta again or throw!
  try {
    openCtrl.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '迟到杂音' } }] })}\n\n`));
  } catch {
    // stream already canceled by reader.cancel() — even better
  }
  await new Promise((r) => setTimeout(r, 180));
  assert.deepEqual(deltas, ['第一句正文。', '第二句正文。'], 'No duplicate delta after [DONE]');
  try {
    openCtrl.close();
  } catch {
    // ignore
  }

  // 2. [DONE] split across two network chunks (even without trailing newline)
  let splitCtrl;
  nextStreamFactory = () => {
    const stream = new ReadableStream({
      start(c) {
        splitCtrl = c;
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '分块测试' } }] })}\n`));
        c.enqueue(enc.encode('data: [DO'));
        setTimeout(() => c.enqueue(enc.encode('NE]')), 10);
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const res2 = await streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { timeoutMs: 800 });
  assert.equal(res2.content, '分块测试', 'Split [DONE] across chunks finishes cleanly');
  try {
    splitCtrl.close();
  } catch {
    // ignore
  }

  // 3. Multi-byte Chinese UTF-8 split mid-character across chunks
  nextStreamFactory = () => {
    const payload = enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '红毯宴会厅' } }] })}\n\ndata: [DONE]\n\n`);
    const cut = payload.indexOf(0xe7) + 1; // split right inside UTF-8 bytes of '红'
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(payload.slice(0, cut));
        c.enqueue(payload.slice(cut));
        c.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const res3 = await streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { timeoutMs: 800 });
  assert.equal(res3.content, '红毯宴会厅', 'Multi-byte Chinese split across chunks decodes cleanly');

  // 4. Clean EOF without [DONE] still succeeds
  nextStreamFactory = () => {
    const stream = new ReadableStream({
      start(c) {
        c.enqueue(enc.encode(`data: ${JSON.stringify({ choices: [{ delta: { content: '无结束符正常关闭' } }] })}`));
        c.close();
      }
    });
    return new Response(stream, { status: 200, headers: { 'content-type': 'text/event-stream' } });
  };
  const res4 = await streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { timeoutMs: 800 });
  assert.equal(res4.content, '无结束符正常关闭', 'Clean close without [DONE] stays supported');

  // 5. Real timeout still aborts as before
  nextStreamFactory = (signal) =>
    new Promise((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(Object.assign(new Error('Aborted'), { name: 'AbortError' })), { once: true });
    });
  await assert.rejects(
    () => streamChatCompletion(cfg, [{ role: 'user', content: 'hi' }], { timeoutMs: 60 }),
    /AbortError|aborted/i,
    'Genuine timeout still aborts cleanly'
  );
});

test('Opt 4: Room-scoped prompts drop disabled special-role guides, keep public rules byte-identical across hidden-role swaps, and preserve core deduction/vote rules', async (t) => {
  const buildGame = (enableSpecial) => {
    const g = new ManorGameEngine(() => {}, { shareHostLlmForBots: false });
    g.registerHuman('c1', {
      name: '测提示词',
      llmConfig: { enabled: true, apiKey: 'sk-opt4', baseUrl: 'http://fixture.invalid', model: 'm-opt4' }
    });
    g.enableSpecialRoles = enableSpecial;
    g.enabledRoles = enableSpecial
      ? { sheriff: true, detective: true, canadian: true, morphling: true, demolitionist: true, dodo: true, pelican: true }
      : { sheriff: false, detective: false, canadian: false, morphling: false, demolitionist: false, dodo: false, pelican: false };
    g.startMatch('c1', 1000);
    const [p1, p2, p3, p4, p5, p6] = g.players;
    p1.role = 'goose';
    p2.role = enableSpecial ? 'morphling' : 'duck';
    p3.role = enableSpecial ? 'pelican' : 'goose';
    p4.role = enableSpecial ? 'dodo' : 'goose';
    p5.role = enableSpecial ? 'detective' : 'goose';
    p6.role = enableSpecial ? 'sheriff' : 'goose';
    g.startMeeting(p1, 'bell', '', '红毯宴会厅', 20000);
    g.phase = 'discuss';
    return g;
  };

  // 1. Compare character counts between Minimal (all special roles OFF) vs Full Special preset
  const captured = {};
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    captured.last = { sys: body.messages[0].content, user: body.messages[1].content };
    return Response.json({
      choices: [{ message: { content: body.messages[0].content.includes('投票决策器') ? '看路线定票\n投票：2号' : '心声：报路线\n发言：我在红毯宴会厅做任务，先听大家路线。' } }]
    });
  });

  const gMin = buildGame(false);
  const gFull = buildGame(true);
  gMin.meetingBrain.clearPrefetch();
  gFull.meetingBrain.clearPrefetch();

  await gMin.meetingBrain.generateSpeechStream(gMin.players[0], gMin);
  const minSpeech = { ...captured.last };
  await gFull.meetingBrain.generateSpeechStream(gFull.players[0], gFull);
  const fullSpeech = { ...captured.last };

  gMin.phase = 'vote';
  await gMin.meetingBrain.decideAllVotesParallel([gMin.players[0]], gMin);
  const minVote = { ...captured.last };
  gFull.phase = 'vote';
  await gFull.meetingBrain.decideAllVotesParallel([gFull.players[0]], gFull);
  const fullVote = { ...captured.last };

  // Minimal preset must drastically shrink vs old 2747 / 1027 baseline and exclude all disabled special-role guides
  assert.ok(minSpeech.sys.length < 700, `Minimal speech system prompt shrunk sharply (got ${minSpeech.sys.length})`);
  assert.ok(minVote.sys.length < 400, `Minimal vote system prompt shrunk sharply (got ${minVote.sys.length})`);
  assert.ok(minSpeech.sys.length < fullSpeech.sys.length, 'Minimal speech prompt shorter than full special-role prompt');
  assert.ok(minVote.sys.length < fullVote.sys.length, 'Minimal vote prompt shorter than full special-role prompt');
  for (const forbidden of ['鹈鹕', '炸弹王', '变形鸭', '呆呆鸟', '加拿大', '侦探', '警长', '网红', '专业杀手', '观鸟者']) {
    assert.ok(!minSpeech.sys.includes(forbidden), `Minimal speech sys must NOT contain disabled role "${forbidden}"`);
    assert.ok(!minVote.sys.includes(forbidden), `Minimal vote sys must NOT contain disabled role "${forbidden}"`);
  }

  // 2. Public rule section & full system prompt MUST be byte-identical when ONLY other players' hidden roles change!
  const pubBefore = buildPublicRoleRules(gFull, 'speech');
  const sysBefore = buildSpeechSystemPrompt(gFull.players[0], gFull);
  const voteSysBefore = buildVoteSystemPrompt(gFull.players[0], gFull);
  // Swap hidden roles of seats 2..6 without changing public room config or seat 1's own role
  gFull.players[1].role = 'duck';
  gFull.players[2].role = 'goose';
  gFull.players[3].role = 'goose';
  gFull.players[4].role = 'goose';
  gFull.players[5].role = 'goose';
  assert.equal(buildPublicRoleRules(gFull, 'speech'), pubBefore, 'Public rules must NEVER leak other seats hidden roles');
  assert.equal(buildSpeechSystemPrompt(gFull.players[0], gFull), sysBefore, 'Speech system prompt byte-identical across hidden-role swaps');
  assert.equal(buildVoteSystemPrompt(gFull.players[0], gFull), voteSysBefore, 'Vote system prompt byte-identical across hidden-role swaps');

  // 3. Functional checks on fixed positions: eyewitness, morphling framing guard, dead-player ban, "别投2号" negative whisper & vote attribution
  const gFun = buildGame(true);
  const [g1, m2, g3, dead4] = gFun.players;
  g1.role = 'goose';
  m2.role = 'morphling';
  g3.role = 'goose';
  dead4.alive = false;
  // 3a: Eyewitness kill proof -> local/LLM votes killer
  g1.addClue(`当面亲眼看见 ${m2.name} 在「庄园厨房」一刀杀了 ${dead4.name}`, m2.name, 100, 15000, true);
  assert.equal(gFun.meetingBrain.decideLocalVote(g1, gFun, [m2.name, g3.name]), m2.name, 'Eyewitness votes killer');
  // 3b: Morphling twin spotted on g3 -> LLM accidentally voting g3 is still guarded away from framed innocent
  g3.ai.spottedFakeOf = new Set([m2.name]);
  g3.llmConfig = { enabled: true, apiKey: 'sk-opt4', baseUrl: 'http://fixture.invalid', model: 'm-opt4' };
  gFun.phase = 'vote';
  const [vMorphGuard] = await gFun.meetingBrain.decideAllVotesParallel([g3], gFun);
  assert.notEqual(vMorphGuard.targetName, m2.name, 'Morphling twin guard still blocks blind vote onto mimicked innocent');
  // 3c: Dead player mention sanitized out of public speech
  const cleanedDead = sanitizeDeadRouteRequests(`大家先投${dead4.name}，再听${dead4.name}补路线！我怀疑${m2.name}。`, gFun);
  assert.ok(!cleanedDead.includes(`投${dead4.name}`) && cleanedDead.includes(m2.name), 'Dead seat vote/route prompt stripped');
  // 3d: Negative whisper "别投2号" redirects vote away from 2号 and records coach_whisper_avoid provenance
  g1.coachWhisper = { text: '别投2号', at: 21000, scope: 'meeting' };
  const [vAvoid] = await gFun.meetingBrain.decideAllVotesParallel([g1], gFun);
  assert.notEqual(vAvoid.targetName, m2.name, 'Negative whisper "别投2号" prevents voting 2号');
  assert.equal(vAvoid.reasonMeta?.kind, 'coach_whisper_avoid', 'Negative whisper records coach_whisper_avoid attribution');
});

test('Opt 5: Coach replay is sent full once per room/match/round/coach, reused across updates, resent only on reconnect, and cleared across rounds/rematch/guess', () => {
  const rm = new RoomManager({ silent: true });
  const { code, room } = rm.createRoom({ now: 1000 });
  const sent1 = [];
  const sent2 = [];
  const mkSock = (bucket) => ({
    readyState: 1,
    send(raw) {
      const parsed = JSON.parse(raw);
      if (parsed.type === 'state') bucket.push({ raw, state: parsed.state });
    },
    close() {}
  });
  const j1 = rm.joinRoom(code, 'coachA', mkSock(sent1), { now: 1000 });
  rm.joinRoom(code, 'coachB', mkSock(sent2), { now: 1000 });

  const g = room.engine;
  g.startMatch('coachA', 2000);
  const [pA, pB, p3, p4] = g.players;
  pA.role = 'goose';
  pB.role = 'goose';
  p3.role = 'duck';
  p4.role = 'goose';
  // Put coachA in Library with p3, coachB in Kitchen with p4 so their POV replays differ!
  const lib = ROOM_ANCHORS['古典图书馆'];
  const kit = ROOM_ANCHORS['庄园厨房'];
  pA.x = lib.x; pA.y = lib.y; p3.x = lib.x + 30; p3.y = lib.y;
  pB.x = kit.x; pB.y = kit.y; p4.x = kit.x + 30; p4.y = kit.y;
  for (let i = 0; i < 12; i++) {
    g.recordActionFrame(3000 + i * 1500, i === 6 ? 'kill' : '');
  }
  g.startMeeting(pA, 'bell', '', '红毯宴会厅', 25000);
  g.phase = 'discuss';
  sent1.length = 0;
  sent2.length = 0;

  // Push 10 consecutive meeting updates with evolving subtitles & vote counts
  for (let i = 0; i < 10; i++) {
    g.meeting.liveSpeech = { speakerId: pA.id, speakerName: pA.name, color: pA.color, text: `实时字幕第${i + 1}段` };
    if (i >= 5) {
      g.phase = 'vote';
      g.phaseEndsAt = 99999;
      g.meeting.votes.set(pA.id, 'skip');
    }
    room.dirty = true;
    rm.stepAll(0.03, 26000 + i * 100);
  }

  assert.equal(sent1.length, 10);
  const full1 = sent1.filter((x) => Array.isArray(x.state.coachReplay));
  const reused1 = sent1.filter((x) => x.state.coachReplay?.unchanged === true);
  assert.equal(full1.length, 1, 'Coach A receives full 12-frame replay exactly ONCE');
  assert.equal(reused1.length, 9, 'Subsequent 9 updates reuse cached replay');
  assert.equal(full1[0].state.coachReplay.length, 12);
  assert.equal(sent1[4].state.meeting.liveSpeech.text, '实时字幕第5段', 'Live subtitles keep updating normally');
  assert.ok(sent1[9].state.meeting.votedIds.includes(pA.id), 'Vote status keeps updating normally');

  // Measure actual bytes saved vs naive 10x full replay
  const optimizedBytes = sent1.reduce((acc, x) => acc + Buffer.byteLength(x.raw), 0);
  const singleReplayBytes = Buffer.byteLength(JSON.stringify(full1[0].state.coachReplay));
  const reusedStubBytes = Buffer.byteLength(JSON.stringify(reused1[0].state.coachReplay));
  const naiveBytes = optimizedBytes + singleReplayBytes * 9 - reusedStubBytes * 9;
  const replaySavedRatio = 1 - (singleReplayBytes + reusedStubBytes * 9) / (singleReplayBytes * 10);
  assert.ok(replaySavedRatio > 0.85, `Replay payload itself drops >85% (got ${(replaySavedRatio * 100).toFixed(1)}%)`);
  assert.ok(optimizedBytes < naiveBytes * 0.65, `Total 10-packet traffic (${optimizedBytes}) drops significantly vs naive (${naiveBytes})`);

  // Distinct POV isolation between coachA and coachB (last frames recorded in Library vs Kitchen)
  const full2 = sent2.filter((x) => Array.isArray(x.state.coachReplay));
  assert.equal(full2.length, 1);
  assert.equal(full1[0].state.coachReplay.at(-1).myRoom, '古典图书馆');
  assert.equal(full2[0].state.coachReplay.at(-1).myRoom, '庄园厨房');
  assert.deepEqual(
    full1[0].state.coachReplay.at(-1).visiblePlayers.map((vp) => vp.name).sort(),
    [pA.name, p3.name].sort()
  );
  assert.deepEqual(
    full2[0].state.coachReplay.at(-1).visiblePlayers.map((vp) => vp.name).sort(),
    [pB.name, p4.name].sort()
  );

  // Reconnect coachA -> ONLY coachA gets full replay again; coachB stays unchanged!
  sent1.length = 0;
  sent2.length = 0;
  rm.leaveRoom('coachA', null, 28000);
  assert.equal(rm.joinRoom(code, 'coachA', mkSock(sent1), { now: 28100, authToken: j1.authToken }).ok, true);
  room.dirty = true;
  rm.stepAll(0.03, 28200);
  assert.ok(Array.isArray(sent1[0]?.state.coachReplay), 'Reconnected coachA receives full replay again');
  assert.equal(sent2[0]?.state.coachReplay?.unchanged, true, 'Connected coachB does NOT receive duplicate full replay');

  // Next round -> new key triggers fresh replay, never stale round-1 replay
  pA.x = kit.x; pA.y = kit.y;
  g.phase = 'roam';
  room.dirty = true;
  rm.stepAll(0.03, 29000);
  pA.x = kit.x; pA.y = kit.y;
  g.recordActionFrame(30000, 'round2');
  g.startMeeting(pA, 'bell', '', '红毯宴会厅', 31000);
  g.phase = 'discuss';
  sent1.length = 0;
  room.dirty = true;
  rm.stepAll(0.03, 31100);
  assert.ok(Array.isArray(sent1[0].state.coachReplay), 'Round 2 sends fresh full replay');
  assert.equal(sent1[0].state.coachReplay.at(-1).myRoom, '庄园厨房', 'Round 2 replay reflects round 2 room, not round 1');

  // Eliminated -> guess mode must clear replay to null (no stale replay leak)
  pA.alive = false;
  sent1.length = 0;
  room.dirty = true;
  rm.stepAll(0.03, 31500);
  assert.equal(sent1[0].state.viewerMode, 'guess');
  assert.equal(sent1[0].state.coachReplay, null, 'Guess mode clears coachReplay to null');

  // Rematch -> new matchSeq produces a brand-new key
  assert.equal(g.startMatch(g.hostId, 40000).ok, true);
  g.recordActionFrame(41000, 'rematch');
  g.startMeeting(g.players[0], 'bell', '', '红毯宴会厅', 42000);
  g.phase = 'discuss';
  sent1.length = 0;
  room.dirty = true;
  rm.stepAll(0.03, 42100);
  assert.ok(Array.isArray(sent1[0].state.coachReplay), 'Rematch sends fresh full replay');
  assert.ok(sent1[0].state.coachReplayKey.includes(`|${g.matchSeq}|`), 'Replay key tracks matchSeq to prevent cross-match bleed');
});

test('Model presets cover all 8 AI-girl providers with up-to-date models and explicit thinking defaults', () => {
  const html = readFileSync(new URL('../index.html', import.meta.url), 'utf8');
  const drawerStart = html.indexOf('id="my-llm-drawer"');
  const drawerEnd = html.indexOf('id="my-base-url"', drawerStart);
  assert.ok(drawerStart > 0 && drawerEnd > drawerStart, 'LLM drawer preset section exists');
  const section = html.slice(drawerStart, drawerEnd);
  const matches = [...section.matchAll(/<button[^>]*class="preset-btn"[^>]*data-url="([^"]+)"[^>]*data-model="([^"]+)"[^>]*data-thinking="([^"]+)"[^>]*>([^<]+)<\/button>/g)];
  const byLabel = Object.fromEntries(matches.map((m) => [m[4].trim(), { url: m[1], model: m[2], thinking: m[3] }]));

  assert.equal(matches.length, 8, 'All 8 AI-girl provider presets exist with data-thinking');
  assert.deepEqual(byLabel.DeepSeek, { url: 'https://api.deepseek.com', model: 'deepseek-flash', thinking: 'none' });
  assert.deepEqual(byLabel['智谱GLM'], { url: 'https://open.bigmodel.cn/api/paas/v4', model: 'glm-5.3-flash', thinking: 'low' });
  assert.deepEqual(byLabel['通义千问'], { url: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-flash', thinking: 'none' });
  assert.deepEqual(byLabel.Kimi, { url: 'https://api.moonshot.cn/v1', model: 'kimi-k3', thinking: 'low' });
  assert.deepEqual(byLabel.OpenAI, { url: 'https://api.openai.com/v1', model: 'gpt-5.4-mini', thinking: 'none' });
  assert.deepEqual(byLabel.Gemini, { url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', thinking: 'low' });
  assert.deepEqual(byLabel.Claude, { url: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', thinking: 'none' });
  assert.deepEqual(byLabel.Grok, { url: 'https://api.x.ai/v1', model: 'grok-4.7', thinking: 'low' });
});

test('Updated presets adapt OpenAI GPT-5 max_completion_tokens, Kimi K3 fixed temp, Gemini 3 minimal, Grok 4.7 xhigh, and 400 fallbacks', async (t) => {
  const bodies = [];
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    if (body.model === 'custom-strict-model' && body.max_tokens !== undefined) {
      return Response.json({ error: { message: "Unsupported parameter: 'max_tokens'. Use 'max_completion_tokens' instead." } }, { status: 400 });
    }
    if (body.model === 'custom-fixed-temp' && body.temperature !== undefined) {
      return Response.json({ error: { message: 'invalid_request_error: temperature only 1.0 is supported' } }, { status: 400 });
    }
    return Response.json({ choices: [{ message: { content: '好' } }] });
  });

  // 1) OpenAI gpt-5.4-mini: uses max_completion_tokens and maps max -> xhigh
  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-oa', baseUrl: 'https://api.openai.com/v1', model: 'gpt-5.4-mini', thinkingEffort: 'max' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).max_tokens, undefined);
  assert.ok(bodies.at(-1).max_completion_tokens >= 6564);
  assert.equal(bodies.at(-1).reasoning_effort, 'xhigh');

  // 2) Kimi kimi-k3: omits temperature, upgrades none -> low, maps medium -> high
  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-km', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64, temperature: 0.7 }
  );
  assert.equal(bodies.at(-1).temperature, undefined);
  assert.equal(bodies.at(-1).reasoning_effort, 'low');

  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-km', baseUrl: 'https://api.moonshot.cn/v1', model: 'kimi-k3', thinkingEffort: 'medium' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64, temperature: 0.7 }
  );
  assert.equal(bodies.at(-1).reasoning_effort, 'high');

  // 3) Gemini 3.8 Flash: maps none -> minimal and max -> high
  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-gm', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).reasoning_effort, 'minimal');

  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-gm', baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.8-flash', thinkingEffort: 'max' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).reasoning_effort, 'high');

  // 4) Grok 4.7: upgrades none -> low and maps max -> xhigh
  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-gk', baseUrl: 'https://api.x.ai/v1', model: 'grok-4.7', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).reasoning_effort, 'low');

  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-gk', baseUrl: 'https://api.x.ai/v1', model: 'grok-4.7', thinkingEffort: 'max' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).reasoning_effort, 'xhigh');

  // 5) Qwen qwen-flash: disables thinking cleanly when effort is none
  await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-qw', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen-flash', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(bodies.at(-1).enable_thinking, false);

  // 6) Generic HTTP 400 fallback for max_completion_tokens and fixed temperature
  const r1 = await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-c1', baseUrl: 'https://api.openai.com/v1', model: 'custom-strict-model', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64 }
  );
  assert.equal(r1.content, '好');
  assert.equal(bodies.at(-1).max_tokens, undefined);
  assert.equal(bodies.at(-1).max_completion_tokens, 64);

  const r2 = await fastSingleCompletion(
    { enabled: true, apiKey: 'sk-c2', baseUrl: 'https://api.moonshot.cn/v1', model: 'custom-fixed-temp', thinkingEffort: 'none' },
    [{ role: 'user', content: 'hi' }],
    { maxTokens: 64, temperature: 0.6 }
  );
  assert.equal(r2.content, '好');
  assert.equal(bodies.at(-1).temperature, undefined);
});

test('Prompt cleanup removes duplicate role list, avoids Canadian self-destruct wording, scopes tactical prompts by role, and refines flashx probe note', async (t) => {
  const g = new ManorGameEngine();
  g.enableSpecialRoles = true;
  g.totalPlayers = 6;
  g.registerHuman('h1', { name: '房主', color: '#38bdf8' });
  g.startMatch('h1', 10000);
  const [p1, p2, p3, p4, p5, p6] = g.players;
  p1.role = 'canadian';
  p2.role = 'duck';
  p3.role = 'goose';
  p4.role = 'goose';
  p5.role = 'goose';
  p6.role = 'goose';
  p6.alive = false;
  g.startMeeting(p2, 'body', p6.name, '红毯宴会厅', 20000);
  g.phase = 'discuss';

  const canCtx = buildCompactContext(p1, g, [p2.name, p3.name, p4.name, p5.name], null, 'speech');
  assert.equal(canCtx.includes('【本局可能出现的特殊职业】'), false, 'No duplicate special role list in user prompt');
  assert.equal(canCtx.includes('加拿大自爆'), false, 'Avoids misleading Canadian self-destruct wording');
  assert.ok(canCtx.includes('非被质疑别首轮裸跳'), 'Reminds real Canadian not to blind-reveal on Round 1');

  const sysGoose = buildTacticalSystemPrompt(p3);
  const sysDuck = buildTacticalSystemPrompt(p2);
  assert.ok(sysGoose.length < 200 && sysDuck.length < 200, 'Role-scoped tactical prompt stays compact');
  assert.ok(!sysGoose.includes('坏鸭纪律') && !sysGoose.includes('鹈鹕纪律'), 'Goose tactical prompt excludes Duck/Pelican rules');
  assert.ok(sysDuck.includes('坏鸭纪律') && !sysDuck.includes('警长纪律'), 'Duck tactical prompt includes only Duck discipline');

  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({ choices: [{ message: { content: '45' } }] })
  );
  const probe = await detectThinkingSupport({
    enabled: true,
    apiKey: 'zhipu-key',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-flashx'
  });
  assert.equal(probe.ok, true);
  assert.ok(probe.note.includes('短题未展开思维链字段'), `Refined Zhipu flashx probe note, got: ${probe.note}`);
});

test('Tea Room dual-door synchronized lock + Birdwatcher X-ray vision across 1 wall/locked door (blocked across 2)', () => {
  const g = new ManorGameEngine();
  g.registerHuman('h_tea', { name: '房主' });
  g.startMatch('h_tea', 1000);
  const [duck, bw, goose] = g.players;
  duck.role = 'duck';
  bw.role = 'birdwatcher';
  goose.role = 'goose';

  // Duck stands in Antique Tea Room and triggers door lock -> BOTH door_tea_n and door_tea_e lock together!
  duck.x = 310;
  duck.y = 730;
  assert.equal(g.triggerDoorLock(duck, 50000), true);
  const closed = g.getClosedDoors(50100);
  const lockedIds = new Set(closed.map((d) => d.id));
  assert.equal(lockedIds.has('door_tea_n') && lockedIds.has('door_tea_e'), true, 'Tea Room locks both north & east doors together');

  // Stand in Gallery (x=615, y=730) looking into Tea Room (x=420, y=730) across locked door_tea_e (x=528..552)
  bw.x = 615;
  bw.y = 730;
  goose.x = 615;
  goose.y = 730;
  assert.equal(canPlayerSeePoint(goose, 420, 730, false, closed), false, 'Normal Goose cannot see through locked Tea Room door');
  assert.equal(canPlayerSeePoint(bw, 420, 730, false, closed), true, 'Birdwatcher peers through 1 locked door within 320px');
  // Beyond 320px or across 2 walls -> blocked even for Birdwatcher
  assert.equal(canPlayerSeePoint(bw, 160, 730, false, closed), false, 'Birdwatcher X-ray respects 320px range limit');
  const body = { id: 'body', victimName: '6号', x: 495, y: 730, roomName: '古董茶室' };
  g.bodies.push(body);
  bw.x = 580;
  stepAIRoam(bw, g, 0.05, 50100);
  assert.equal(g.phase, 'roam', 'A locked door still blocks reporting even with X-ray vision');
  bw.x = 470;
  stepAIRoam(bw, g, 0.05, 50200);
  assert.equal(g.phase, 'alert', 'Birdwatcher can report from the same side of the door');
});

test('Close-range role abilities cannot cross the locked tea room door', async t => {
  const cases = [
    ['duck', 'tryKill'], ['sheriff', 'tryKill'], ['professional', 'tryKill'],
    ['demolitionist', 'plantBomb'], ['detective', 'inspectPlayer'],
    ['pelican', 'pelicanSwallow'], ['goose', 'tryPassBomb']
  ];
  for (const [role, action] of cases) {
    await t.test(action + ' ' + role, () => {
      const g = new ManorGameEngine();
      g.registerHuman('host', {});
      g.startMatch('host', 1000);
      const [actor, target, locker] = g.players;
      actor.role = role;
      target.role = role === 'sheriff' ? 'duck' : 'goose';
      locker.role = 'duck';
      locker.x = 310; locker.y = 730;
      actor.x = 503; actor.y = 730;
      target.x = 578; target.y = 730;
      if (action === 'tryPassBomb') actor.bomb = { armedAt: 1000, lastPassAt: 1000, explodesAt: 80000 };
      assert.ok(g.triggerDoorLock(locker, 50000));
      assert.equal(g[action](actor, target, 50100), false, 'Closed door blocks contact');
      assert.ok(g[action](actor, target, 70000), 'Same actors can interact when the door opens');
    });
  }
});

test('Dual-valve Fire Crisis: blocks bell, clears when both West & East valves close, and awards Duck win on 40s timeout', () => {
  const g = new ManorGameEngine();
  g.registerHuman('h_fire', { name: '救火测试' });
  g.startMatch('h_fire', 1000);
  const [duck, g1, g2] = g.players;
  duck.role = 'duck';
  g1.role = 'goose';
  g2.role = 'goose';

  assert.equal(g.triggerFireCrisis(duck, 50000), true);
  assert.ok(g.fireCrisis, 'Fire crisis is active');
  assert.equal(g.canRingEmergencyBell(g1, 50100), false, 'Cannot ring bell during active Fire Crisis');

  // Close West valve in Study
  const [west, east] = CRISIS_VALVES;
  g1.x = west.x;
  g1.y = west.y;
  g.progressCrisisValve(g1, west.id, 1.6, 51000);
  assert.ok(g.fireCrisis && g.fireCrisis.valves[west.id].fixed, 'West valve closed while crisis still waits for East');

  // Close East valve in Kitchen -> clears crisis
  g2.x = east.x;
  g2.y = east.y;
  g.progressCrisisValve(g2, east.id, 1.6, 52000);
  assert.equal(g.fireCrisis, null, 'Closing both valves clears Fire Crisis');

  // Timeout check -> Duck wins immediately after 40s!
  assert.equal(g.triggerFireCrisis(duck, 100000), true);
  g.step(0.05, 141000);
  assert.equal(g.phase, 'ended');
  assert.equal(g.summary?.winner, 'duck', 'Unresolved Fire Crisis timeout grants Duck victory');
});

test('Celebrity death broadcasts exact timestamp ONLY to Good Geese with co-located witnesses; Ducks & Neutrals receive nothing', () => {
  const events = [];
  const g = new ManorGameEngine((ev) => events.push(ev));
  g.registerHuman('h_cel', { name: '网红测试' });
  g.startMatch('h_cel', 1000);
  const [duck, celeb, good1, good2, peli] = g.players;
  duck.role = 'duck';
  celeb.role = 'celebrity';
  good1.role = 'goose';
  good2.role = 'goose';
  peli.role = 'pelican';

  // Good1 and Good2 stand together in Dining Hall; Duck kills Celebrity in Kitchen
  good1.x = 1290; good1.y = 1090;
  good2.x = 1340; good2.y = 1090;
  duck.x = 2140; duck.y = 420;
  celeb.x = 2160; celeb.y = 420;

  assert.equal(g.tryKill(duck, celeb, 30000), true);
  const celebEv = events.find((e) => e.type === 'celebrity_died');
  assert.ok(celebEv, 'celebrity_died event emitted');
  assert.ok(g.filterEventFor(celebEv, good1.id, 30100), 'Good Goose receives celebrity_died alert');
  assert.equal(g.filterEventFor(celebEv, duck.id, 30100), null, 'Duck NEVER receives celebrity_died alert');
  assert.equal(g.filterEventFor(celebEv, peli.id, 30100), null, 'Pelican NEVER receives celebrity_died alert');
  assert.ok(
    good1.hardClues.some((c) => c.text.includes('网红') && c.text.includes(good2.name)),
    'Good1 records co-located Good2 as timestamp alibi witness when Celebrity died'
  );
  assert.equal(
    duck.hardClues.some((c) => c.text.includes('网红')),
    false,
    'Duck gets no Celebrity death clue'
  );
});

test('Professional Killer leaves Good-invisible corpses that auto-report only when a Good Goose steps on them', () => {
  const g = new ManorGameEngine();
  g.registerHuman('h_good', { name: '好人教练' });
  g.registerHuman('h_duck', { name: '坏鸭教练' });
  g.startMatch('h_good', 1000);
  const [good, duck2, pro, victim, g5, g6] = g.players;
  good.role = 'goose';
  duck2.role = 'duck';
  pro.role = 'professional';
  victim.role = 'goose';
  g5.role = 'goose';
  g6.role = 'goose';

  pro.x = 2140; pro.y = 420;
  victim.x = 2160; victim.y = 420;
  good.x = 2280; good.y = 420; // Same room (~120px away), unobstructed LOS!
  duck2.x = 2280; duck2.y = 420;

  assert.equal(g.tryKill(pro, victim, 30000), true);
  assert.equal(g.bodies.length, 1);
  assert.equal(g.bodies[0].hiddenFromGood, true);

  // Good snapshot hides the body even at 120px in same room; Duck snapshot still sees it
  const goodSnap = g.getSnapshotFor(good.id, 30100);
  const duckSnap = g.getSnapshotFor(duck2.id, 30100);
  assert.equal(goodSnap.bodies.length, 0, 'Good Goose cannot see Professional Killer hidden body');
  assert.equal(duckSnap.bodies.length, 1, 'Duck faction can still see hidden body');
  assert.equal(Object.hasOwn(duckSnap.bodies[0], 'killerId'), false);

  // Good Goose steps directly over the hidden body (<= 52px) -> automatic report triggers meeting!
  good.x = 2170; good.y = 420;
  g.step(0.05, 30500);
  assert.equal(g.phase, 'alert', 'Stepping on hidden body auto-triggers meeting alert');
  assert.equal(g.meeting?.reporterId, good.id);
  assert.equal(g.meeting?.deathCause, 'professional');
  g.phase = 'discuss';
  assert.ok(g.getCoachReplayFor(duck2.id).some((f) => f.visibleBodies.length));
  assert.ok(g.getCoachReplayFor(good.id).every((f) => !f.visibleBodies.length));
});

test('Witnesses can only accuse a bystander beside a body visible to them', () => {
  const g = new ManorGameEngine();
  g.registerHuman('host', {});
  g.startMatch('host', 1000);
  const [observer, bystander] = g.players;
  observer.role = 'goose';
  observer.x = 2280; observer.y = 420;
  bystander.x = 2180; bystander.y = 420;
  for (const p of g.players.slice(2)) p.alive = false;
  const body = { id: 'corpse', victimName: '3号', x: 2160, y: 420, roomName: '书房', hiddenFromGood: true };
  g.bodies.push(body);
  const sawBody = () => observer.clues.some((c) => c.target === bystander.name && c.text.includes(body.victimName));
  updateWitnessLog(observer, g, 30000);
  assert.equal(sawBody(), false);
  body.hiddenFromGood = false;
  updateWitnessLog(observer, g, 32000);
  assert.equal(sawBody(), true);
});

test('Detective cannot use a hidden body as a signal to inspect early', () => {
  const g = new ManorGameEngine();
  g.registerHuman('host', {});
  g.startMatch('host', 1000);
  const [detective, other] = g.players;
  detective.role = 'detective';
  detective.x = 2280; detective.y = 420;
  other.x = 2260; other.y = 420;
  const now = g.roamStartedAt + (OPENING_KILL_LOCK_SEC + 1) * 1000;
  detective.lastInspectAt = -Infinity;
  detective.ai.tactical.lastAskedAt = -Infinity;
  const body = { x: 2160, y: 420, hiddenFromGood: true };
  g.bodies.push(body);
  assert.notEqual(detectTacticalTrigger(detective, g, now)?.kind, 'detective_inspect');
  body.hiddenFromGood = false;
  assert.equal(detectTacticalTrigger(detective, g, now)?.kind, 'detective_inspect');
});

test('Two Ducks meeting alone trigger secret Duck Huddle with plan/action sync while hiding completely from Good viewers', () => {
  const events = [];
  const g = new ManorGameEngine((ev) => events.push(ev));
  g.registerHuman('h_duck', { name: '坏鸭教练' });
  g.registerHuman('h_good', { name: '好人教练' });
  g.registerHuman('h_spec', { name: '上帝观战', spectator: true });
  assert.equal(g.updateLobbySettings({ totalPlayers: 8, duckCount: 2 }, 'h_duck'), true);
  g.startMatch('h_duck', 1000);
  assert.equal(g.players.length, 8);
  const [duck1, good1, duck2, ...rest] = g.players;
  duck1.role = 'duck';
  duck2.role = 'professional';
  good1.role = 'goose';
  for (const r of rest) {
    r.role = 'goose';
    r.x = 2100;
    r.y = 1400; // Far away in kitchen/cellar
  }

  // Place both Ducks alone in Antique Tea Room (no non-Ducks nearby)
  const tNow = 30000;
  duck1.x = 300; duck1.y = 740;
  duck2.x = 360; duck2.y = 740;
  good1.x = 2100; good1.y = 420;

  assert.equal(isDuckHuddleSafe(duck1, duck2, g, []), true, 'Two Ducks alone should be safe to huddle');
  const huddleOpts = buildDuckHuddleOptions(duck1, duck2, '古董茶室', g);
  assert.ok(huddleOpts.some((o) => o.intent === 'duck_divert'), 'Should offer diversion sabotage huddle option');

  // If a Good Goose is within 340px or line of sight, huddle MUST be unsafe!
  good1.x = 460; good1.y = 740;
  assert.equal(isDuckHuddleSafe(duck1, duck2, g, []), false, 'Nearby Good witness must block secret huddle');
  good1.x = 2100; good1.y = 420;

  // Step roam chat for duck1 -> triggers secret Duck Huddle!
  g.roundNumber = 1; // First meeting finished, now roaming before the second.
  duck1.ai.lastChatAt = 0;
  duck2.ai.lastChatAt = 0;
  stepAIRoamChat(duck1, g, tNow);
  const lastLog = g.roamChatLog.at(-1);
  assert.ok(lastLog && lastLog.secretDuck, 'Secret duck huddle should be logged with secretDuck=true');
  assert.ok(duck1.ai.duckPlan && duck2.ai.duckPlan, 'Both Ducks must store the agreed duckPlan for Round Table');

  // Privacy isolation: Good coach cannot see secret bubble, roamChatLog, or roam_chat event; Duck & Spectator CAN!
  const goodSnap = g.getSnapshotFor(good1.id, tNow + 100);
  const duckSnap = g.getSnapshotFor(duck1.id, tNow + 100);
  const specSnap = g.getSnapshotFor('h_spec', tNow + 100);
  assert.equal(goodSnap.roamChats.some((c) => c.secretDuck), false, 'Good player must NEVER see secretDuck roamChats');
  assert.equal(duckSnap.roamChats.some((c) => c.secretDuck), true, 'Duck player sees secretDuck roamChats');
  assert.equal(specSnap.roamChats.some((c) => c.secretDuck), true, 'Spectator sees secretDuck roamChats');
  const d1InSpec = specSnap.players.find((p) => p.id === duck1.id);
  assert.equal(d1InSpec?.bubbleSecret, true, 'Spectator sees bubbleSecret=true');

  const chatEv = events.findLast((e) => e.type === 'roam_chat' && e.secretDuck);
  assert.ok(chatEv, 'secretDuck roam_chat event emitted');
  assert.equal(g.filterEventFor(chatEv, good1.id, tNow + 100), null, 'Good player must NOT receive secretDuck roam_chat event');
  assert.ok(g.filterEventFor(chatEv, duck1.id, tNow + 100), 'Duck player receives secretDuck roam_chat event');

  // Round-Table prompt includes the agreed secret duck plan for Duck teammates!
  g.startMeeting(duck1, 'bell', '', '红毯宴会厅', tNow + 1000);
  const aliveOthers = g.players.filter((p) => p.alive && p.id !== duck2.id).map((p) => p.name);
  const duck2Ctx = buildCompactContext(duck2, g, aliveOthers, null, 'speech');
  assert.ok(duck2Ctx.includes('路上刚私下密谋过'), 'Round-Table prompt must feed secret duckPlan into team coordination');
});

test('Same-line 心声/发言 parsing never leaks speech into thought, and meeting context hides Pelican digestion & Professional corpse causes from bystanders', async t => {
  const { game } = openCoachMeeting();
  const [p1, p2, peli, rep] = game.players;
  p1.role = 'goose';
  p2.role = 'goose';
  peli.role = 'pelican';
  rep.role = 'goose';
  game.meeting.digestedNames = [p2.name];
  p2.alive = false;
  p2.diedRound = game.meeting.round;
  game.meeting.reason = 'body';
  game.meeting.reporterId = rep.id;
  game.meeting.reporterName = rep.name;
  game.meeting.victimName = '6号';
  game.meeting.deathCause = 'professional';

  const sys = buildSpeechSystemPrompt(p1, game);
  assert.ok(sys.includes('救不回死者'), 'Public Pelican role rules explain meeting digestion cannot be rescued');

  const aliveOthers = game.players.filter((p) => p.alive && p.id !== p1.id).map((p) => p.name);
  const bystanderCtx = buildCompactContext(p1, game, aliveOthers, null, 'speech');
  assert.equal(bystanderCtx.includes('鹈鹕腹中的'), false, 'System must NOT leak Pelican digestion cause to players');
  assert.equal(bystanderCtx.includes('此尸体对好人隐身'), false, 'System must NOT broadcast Professional hidden-corpse proof to bystanders');
  assert.ok(bystanderCtx.includes(`${p2.name}`) && bystanderCtx.includes('未被报尸'), 'Bystander only sees objective unreported death fact');

  const repOthers = game.players.filter((p) => p.alive && p.id !== rep.id).map((p) => p.name);
  const reporterCtx = buildCompactContext(rep, game, repOthers, null, 'speech');
  assert.ok(reporterCtx.includes('踩到了专业杀手留下的隐身尸'), 'Only the Good reporter who stepped on the invisible corpse gets the first-hand auto-report experience');

  // Same-line 心声 + 发言 must parse cleanly without fallback or thought contamination
  p1.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: '心声：只能争取4号。发言：4号，我刚才在书房做任务，请5号补路线。' } }]
    })
  );
  const res = await game.meetingBrain.generateSpeechStream(p1, game);
  assert.equal(res.source, 'llm', 'Same-line 心声/发言 should parse as real llm speech');
  assert.equal(res.thought.includes('发言'), false, `Thought must not contain 发言: ${res.thought}`);
  assert.ok(res.speech.includes('4号，我刚才在书房做任务'), `Speech parsed cleanly: ${res.speech}`);
});

test('Autonomous strategy prompt, cross-round private strategy notes, and freeform Duck Huddle work cleanly', async t => {
  const { game } = openCoachMeeting();
  const [duck1, duck2, g3, g4] = game.players;
  duck1.role = 'duck';
  duck2.role = 'professional';
  g3.role = 'birdwatcher';
  g4.role = 'goose';

  // 1. Speech system prompt uses first-principles strategic thinking and allows natural freeform / short pass speech
  const sysPrompt = buildSpeechSystemPrompt(duck1, game);
  assert.ok(sysPrompt.includes('自主博弈心法') && sysPrompt.includes('信息差'), 'System prompt must teach first-principles game-theory reasoning');
  assert.match(sysPrompt, /不必[^。！]*完整路线/);
  assert.match(sysPrompt, /简短过麦/);
  assert.equal(sysPrompt.includes('编合理假目击或1v1反咬'), false, 'Old rigid canned-trick wording should be removed');

  // 1b. Short natural pass speech ("先过了听后面说") passes cleanly as real LLM speech without fallback
  g4.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  t.mock.method(globalThis, 'fetch', async () =>
    Response.json({
      choices: [{ message: { content: '心声：没线索先藏着听后置位怎么盘\n发言：我没见着人，先过了听后面说。' } }]
    })
  );
  const shortRes = await game.meetingBrain.generateSpeechStream(g4, game);
  assert.equal(shortRes.source, 'llm', 'Short pass speech must stay real llm output');
  assert.equal(shortRes.speech, '我没见着人，先过了听后面说。');

  // 2. Cross-round private strategy note persists across rounds and feeds into next Round-Table prompt
  game.recordStrategyNote(duck1, '先保4号攒信任，下轮骗进茶室单杀', 1);
  game.meeting.round = 2;
  const aliveOthers = game.players.filter((p) => p.alive && p.id !== duck1.id).map((p) => p.name);
  const ctx = buildCompactContext(duck1, game, aliveOthers, null, 'speech');
  assert.ok(ctx.includes('我的跨轮私人战略笔记') && ctx.includes('先保4号攒信任'), 'Next-round prompt must include saved private strategy note');

  // 3. Freeform LLM Duck Huddle (no numbered menu!) parses free strategy, triggers fire crisis, and logs strategyNote
  const g2 = new ManorGameEngine();
  g2.registerHuman('h1', { name: '房主' });
  assert.equal(g2.updateLobbySettings({ totalPlayers: 8, duckCount: 2 }, 'h1'), true);
  g2.startMatch('h1', 1000);
  assert.equal(g2.players.length, 8);
  const [d1, d2, ...others] = g2.players;
  d1.role = 'duck';
  d2.role = 'professional';
  for (const o of others) {
    o.role = 'goose';
    o.x = 2100;
    o.y = 1400;
  }
  d1.x = 300; d1.y = 740;
  d2.x = 350; d2.y = 740;
  d1.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let huddlePrompt = '';
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body);
    huddlePrompt = body.messages.map((m) => m.content).join('\n');
    return Response.json({
      choices: [{ message: { content: `${d2.name}我马上放火引开人群，你去古董茶室蹲落单！` } }]
    });
  });
  d1.ai.lastChatAt = 0;
  d2.ai.lastChatAt = 0;
  stepAIRoamChat(d1, g2, 30000);
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(huddlePrompt.includes('编号|'), false, 'Freeform Duck Huddle prompt must not restrict to numbered menu');
  assert.ok(g2.fireCrisis, 'Freeform Duck Huddle mentioning 放火 must trigger Fire Crisis');
  assert.ok(d2.ai.strategyNotes?.some((n) => n.includes('双狼密谋')), 'Huddle must persist into teammate strategyNotes');
});

test('A delayed huddle reply cannot start a fire after the meeting or in the next match', async t => {
  for (const nextMatch of [false, true]) {
    const g = new ManorGameEngine();
    g.registerHuman('host', {});
    g.startMatch('host', 1000);
    const [a, b, ...others] = g.players;
    a.role = b.role = 'duck';
    a.x = 300; b.x = 350; a.y = b.y = 740;
    for (const p of others) { p.role = 'goose'; p.x = 2100; p.y = 1400; }
    a.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
    let finish;
    const request = t.mock.method(globalThis, 'fetch', () => new Promise((r) => { finish = r; }));
    stepAIRoamChat(a, g, 30000);
    assert.equal(typeof finish, 'function');
    if (nextMatch) {
      g.returnToLobby('host');
      g.startMatch('host', 40000);
    } else {
      g.startMeeting(a, 'bell', '', '古董茶室', 31000);
      g.phase = 'roam';
    }
    finish(Response.json({ choices: [{ message: { content: '我去放火引开人群，你蹲茶室。' } }] }));
    await new Promise((r) => setImmediate(r));
    assert.equal(g.roamChatLog.length, 0);
    assert.ok(!g.fireCrisis);
    request.mock.restore();
  }
});

test('Human-like bomb panic: armed victim yells suspect name and chases recent brush-by planter back instead of random bystander', () => {
  const g = new ManorGameEngine();
  g.registerHuman('h_bomber', { name: '测试房主' });
  g.startMatch('h_bomber', 1000);
  const [victim, bomber, bystander] = g.players;
  victim.role = 'goose';
  bomber.role = 'demolitionist';
  bystander.role = 'goose';

  const t0 = 30000;
  victim.x = 1200; victim.y = 700;
  bomber.x = 1260; bomber.y = 700;
  bystander.x = 1140; bystander.y = 700; // Closer bystander, NOT the planter!
  victim.ai.closeContacts = [{ name: bomber.name, at: t0 - 1500 }];

  assert.equal(g.tryKill(bomber, victim, t0), true);
  // Move bomber slightly farther than bystander (still within 620px) before fuse arms
  bomber.x = 1360; bomber.y = 700;
  bystander.x = 1120; bystander.y = 700;
  g.stepBombs(t0 + 2000);

  assert.ok(victim.bubbleText.includes(bomber.name), `Armed victim must yell suspect name in bubble: ${victim.bubbleText}`);
  assert.deepEqual(victim.ai.bombSuspectNames, [bomber.name]);

  // Step AI roam: victim should prioritize chasing bomber to slap the bomb back, NOT the closer innocent bystander!
  victim.ai.lastBombShoutAt = 0;
  stepAIRoam(victim, g, 0.05, t0 + 4500);
  assert.ok(victim.statusText.includes(bomber.name) && victim.statusText.includes('反手还雷'), `Victim should chase suspect back: ${victim.statusText}`);
  assert.ok(victim.bubbleText.includes(bomber.name), `Running shout must keep calling out suspect: ${victim.bubbleText}`);

  // Regression guard: tactical fix_power and fix_crisis shout cleanly without ReferenceError
  victim.bomb = null;
  victim.bubbleText = '';
  victim.ai.lastChatAt = t0 + 5000;
  g.triggerLightsOut(bomber, t0 + 5000);
  victim.ai.tactical = { action: 'fix_power', expiresAt: t0 + 20000 };
  stepAIRoam(victim, g, 0.05, t0 + 5100);
  assert.ok(victim.bubbleText.includes('停电'), `fix_power shout works cleanly: ${victim.bubbleText}`);

  g.lightsOut = false;
  g.lastSabotageAt = 0;
  victim.bubbleText = '';
  victim.ai.lastChatAt = t0 + 6000;
  g.triggerFireCrisis(bomber, t0 + 6000);
  victim.ai.tactical = { action: 'fix_crisis', expiresAt: t0 + 25000 };
  stepAIRoam(victim, g, 0.05, t0 + 6100);
  assert.ok(victim.bubbleText.includes('着火'), `fix_crisis shout works cleanly: ${victim.bubbleText}`);
});

test('Vote parser picks explicit target seat ("2号像钓鱼，投5号" -> 5号) and vote context carries own last thought', async t => {
  const { game } = openCoachMeeting();
  const [voter, s2, s3, s4, s5] = game.players;
  voter.role = 'goose';
  s2.role = 'sheriff';
  s5.role = 'pelican';
  game.phase = 'vote';
  game.meeting.transcript = [
    {
      speakerId: voter.id,
      speakerName: voter.name,
      text: `${s2.name}别拿我垫背，${s5.name}你后花园贴着人，圆一下？`,
      thought: `${s5.name}贴尸拍铃最脏，${s2.name}像钓鱼，票${s5.name}稳。`
    }
  ];
  voter.llmConfig = { enabled: true, apiKey: 'fixture', baseUrl: 'http://fixture.invalid', model: 'fixture' };
  let capturedVotePrompt = '';
  let reply = `${s2.name}像钓鱼但${s5.name}最脏，投票：${s5.name}`;
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    capturedVotePrompt = JSON.parse(options.body).messages.at(-1).content;
    return Response.json({
      choices: [{ message: { content: reply } }]
    });
  });
  const decs = await game.meetingBrain.decideAllVotesParallel([voter], game);
  assert.ok(capturedVotePrompt.includes('我刚才内心定论') && capturedVotePrompt.includes(`票${s5.name}稳`), 'Vote prompt must preserve own last thought');
  assert.equal(decs[0].targetName, s5.name, `Vote parser must pick ${s5.name}, never earlier-mentioned ${s2.name}`);
  for (const choice of ['skip', '弃票', s3.name]) {
    reply = `投票：${choice}（${s2.name}的路线也值得查）`;
    const [vote] = await game.meetingBrain.decideAllVotesParallel([voter], game);
    assert.equal(vote.targetName, choice === s3.name ? s3.name : 'skip');
  }
});

test('extractAccusedTargets does not blame witness/detective/reporter cited in an accusation against the culprit', () => {
  const seats = ['1号', '2号', '3号', '5号', '7号'];
  const h1 = extractAccusedTargets('我末置位定票：3号上轮就被7号目击吞人，这轮又头一个报尸，位置太巧。我票3号，5号跟上。', seats);
  assert.ok((h1.get('3号') || 0) >= 40, 'True culprit 3号 should receive strong accusation score');
  assert.equal(h1.get('7号'), undefined, 'Witness 7号 in "被7号目击吞人" must never be misclassified as accused');

  const h2 = extractAccusedTargets('7号亲眼见3号吞人，5号验出3号血手印，直接投3号。', seats);
  assert.ok((h2.get('3号') || 0) >= 40, '3号 should remain accused');
  assert.equal(h2.get('7号'), undefined, 'Eyewitness 7号 must not be flagged');
  assert.equal(h2.get('5号'), undefined, 'Detective 5号 must not be flagged');

  const h3 = extractAccusedTargets('7号当面刀了3号，快出7号。', seats);
  assert.ok((h3.get('7号') || 0) >= 40, 'Actual killer 7号 in "7号当面刀了3号" must still be flagged');
  assert.equal(h3.get('3号'), undefined, 'Victim 3号 must not be flagged');
});

test('Detective/Sheriff prompts stay distinct, quoting another Detective does not trigger fake-claim alert, and coach replay deduplicates repeated corpse tags', () => {
  const { game } = openCoachMeeting();
  const [det, shf, p3, p4, p5, p6] = game.players;
  det.role = 'detective';
  shf.role = 'sheriff';
  p3.role = 'goose';
  p6.role = 'goose';

  const detSys = buildSpeechSystemPrompt(det, game);
  const shfSys = buildSpeechSystemPrompt(shf, game);
  assert.ok(detSys.includes('不是警长') && detSys.includes('切勿抢跳警长'), 'Detective prompt explicitly forbids claiming Sheriff');
  assert.ok(shfSys.includes('不是侦探') && shfSys.includes('切勿抢跳侦探'), 'Sheriff prompt explicitly forbids claiming Detective');

  // Quoting "2号自称侦探，验3号清白" must NOT trigger fake-Detective counter-claim alert against 6号
  game.meeting.transcript = [
    { speakerId: p6.id, speakerName: p6.name, text: `倒是${det.name}自称侦探，验${p3.name}清白又跟${p3.name}口径一模一样，我怀疑抱团。` }
  ];
  const detCtx = buildCompactContext(det, game, [shf.name, p3.name, p4.name, p5.name, p6.name], null, 'speech');
  assert.equal(detCtx.includes('侦探抓假跳'), false, 'Quoting another player checking someone must not flag speaker as fake Detective');

  // Coach replay records "⚡ 发现X倒地" only once per corpse even if seen across multiple consecutive frames
  game.roundNumber = 1;
  game.phase = 'discuss';
  game._coachReplayCache.clear();
  const body = { id: 'b1', victimName: p4.name, x: det.x + 20, y: det.y, roomName: '庄园厨房', hiddenToGood: false };
  game.actionFrames = [0, 2, 4].map((sec) => ({
    round: 1,
    sec,
    time: `00:0${sec}`,
    lightsOut: false,
    closedDoors: [],
    sounds: [],
    bodies: [body],
    players: [{ id: det.id, name: det.name, dispName: det.name, color: det.color, dispColor: det.color, x: det.x, y: det.y, role: det.role, alive: true, swallowedBy: null, roomName: '庄园厨房' }]
  }));
  const replay = game.getCoachReplayFor(det.id);
  const bodyTagCount = replay.filter((fr) => String(fr.highlight || '').includes(`发现${p4.name}倒地`)).length;
  assert.equal(bodyTagCount, 1, 'Same corpse should only produce one discovery highlight tag per round');
});

test('Lie detector catches claiming to meet a prior-round dead seat, and co-travel split requires different rooms', () => {
  const { game } = openCoachMeeting();
  const [p1, p2, p3, p4] = game.players;
  p4.alive = false;
  p4.diedRound = 1;
  game.roundNumber = 2;
  game.meeting.round = 2;
  game.meeting.transcript = [
    { speakerId: p2.id, speakerName: p2.name, text: `我离开图书馆去的厨房，在厨房还撞见${p4.name}打了照面。` },
    { speakerId: p3.id, speakerName: p3.name, text: `我上轮在厨房见过${p4.name}，本轮一直在书房。` }
  ];
  const flags = detectTranscriptContradictions(p1, game, Date.now());
  assert.ok(
    flags.some((f) => f.targetName === p2.name && f.text.includes(p4.name) && f.text.includes('第1轮')),
    'Claiming to meet a prior-round dead seat this round must be flagged as a contradiction'
  );
  assert.equal(
    flags.some((f) => f.targetName === p3.name && f.text.includes(p4.name)),
    false,
    'Explicitly referencing a prior-round sighting ("上轮见过") must not be false-flagged'
  );

  // Co-travel split must only trigger when players actually move into DIFFERENT rooms
  game.actionFrames = [
    {
      round: 1,
      sec: 10,
      time: '00:10',
      players: [
        { name: p1.name, alive: true, swallowedBy: null, roomName: '肖像画廊', x: 100, y: 100 },
        { name: p2.name, alive: true, swallowedBy: null, roomName: '肖像画廊', x: 150, y: 100 }
      ]
    },
    {
      round: 1,
      sec: 14,
      time: '00:14',
      players: [
        { name: p1.name, alive: true, swallowedBy: null, roomName: '肖像画廊', x: 100, y: 100 },
        { name: p2.name, alive: true, swallowedBy: null, roomName: '肖像画廊', x: 520, y: 100 }
      ]
    },
    {
      round: 1,
      sec: 18,
      time: '00:18',
      players: [
        { name: p1.name, alive: true, swallowedBy: null, roomName: '肖像画廊', x: 100, y: 100 },
        { name: p2.name, alive: true, swallowedBy: null, roomName: '红毯宴会厅', x: 600, y: 100 }
      ]
    }
  ];
  const facts = game.buildFactCheckData();
  const key = [p1.name, p2.name].sort().join('|');
  const pair = facts.pairCoTravel[1]?.[key];
  assert.ok(pair?.split, 'Cross-room separation should record split');
  assert.equal(pair.split.sec, 18, 'Same-room distance drift at 00:14 must not record a bogus same-room split');
  assert.notEqual(pair.split.roomA, pair.split.roomB, 'Recorded split must show two distinct rooms');
});

test('Glass partition windows allow sightlines while blocking movement & melee skills, and all 8 round-table spawns are obstacle-free', () => {
  assert.equal(WINDOWS.length, 3, 'Manor should expose 3 transparent Gothic glass partition windows');
  for (const win of WINDOWS) {
    const cx = win.x + win.w / 2;
    const cy = win.y + win.h / 2;
    const sideA = win.vertical ? { x: win.x - 42, y: cy } : { x: cx, y: win.y - 42 };
    const sideB = win.vertical ? { x: win.x + win.w + 42, y: cy } : { x: cx, y: win.y + win.h + 42 };
    const viewer = { x: sideA.x, y: sideA.y, role: 'goose', alive: true };
    const killer = { x: sideA.x, y: sideA.y, role: 'duck', alive: true };
    const target = { x: sideB.x, y: sideB.y, role: 'goose', alive: true };

    assert.equal(
      canPlayerSeePoint(viewer, sideB.x, sideB.y, false, []),
      true,
      `Good player should see cleanly across glass window ${win.id}`
    );
    assert.equal(
      isSegmentClear(sideA.x, sideA.y, sideB.x, sideB.y, 0, false, [], false),
      false,
      `Movement/path segment must still be blocked by glass window ${win.id}`
    );
    assert.equal(
      isWithinReach(killer, target, 120, []),
      false,
      `Melee kill/ability must NEVER cross solid glass window ${win.id}`
    );
  }

  // All 8 round-table spawn seats must stay obstacle-free and well spaced
  assert.equal(TABLE_SPAWNS.length, 8);
  for (let i = 0; i < TABLE_SPAWNS.length; i++) {
    const sp = TABLE_SPAWNS[i];
    const resolved = resolveWallCollision(sp.x, sp.y, PLAYER_RADIUS, []);
    assert.ok(dist2D(sp.x, sp.y, resolved.x, resolved.y) < 0.5, `Spawn ${i} must not collide with table or wall`);
    for (let j = i + 1; j < TABLE_SPAWNS.length; j++) {
      assert.ok(dist2D(sp.x, sp.y, TABLE_SPAWNS[j].x, TABLE_SPAWNS[j].y) > PLAYER_RADIUS * 3, `Spawns ${i} and ${j} must be well separated`);
    }
  }
});

test('Final deciding ejection suppresses elimChoicePending modal so settlement is never blocked', () => {
  const { game } = openCoachMeeting();
  const [p1, p2, p3, p4, p5, p6] = game.players;
  // Set up final 3-player state: 1 Duck (p1, human coach) vs 2 Geese (p2, p3); ejecting p1 decides match immediately
  p1.role = 'duck';
  p2.role = 'goose';
  p3.role = 'goose';
  for (const dead of [p4, p5, p6]) dead.alive = false;
  game.phase = 'vote';
  game.meeting.votes.set(p2.id, p1.id);
  game.meeting.votes.set(p3.id, p1.id);
  game.meeting.votes.set(p1.id, p2.id);
  game.tallyVotesAndEject(Date.now());

  assert.equal(game.phase, 'eject');
  assert.equal(game.ejectResult?.willSettleNow, true, 'Deciding ejection should mark willSettleNow');
  const snap = game.getSnapshotFor(p1.id, Date.now());
  assert.equal(snap.elimChoicePending, false, 'Deciding ejection must NOT block settlement with elimChoicePending modal');
});








