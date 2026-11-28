import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BELL_POINT,
  CCTV_CAMERAS,
  DOORS,
  POWER_BOX,
  ROOM_ANCHORS,
  ROOMS,
  SECURITY_DESK,
  TASKS,
  VENTS,
  WAYPOINTS
} from '../shared/manorMap.js';
import {
  BOMB_FUSE_SEC,
  EMERGENCY_COOLDOWN_SEC,
  isDuckRole,
  OPENING_KILL_LOCK_SEC,
  PLAYER_COLORS,
  PLAYER_RADIUS,
  RECONNECT_GRACE_MS
} from '../shared/protocol.js';
import {
  canPlayerSeePoint,
  isSegmentClear,
  resolveBodyCollisions,
  resolveWallCollision
} from '../server/physics.js';
import { findPath2D, updateWitnessLog } from '../server/aiMotion.js';
import {
  extractAccusedTargets,
  extractDeclaredVote,
  extractLiveSpeechPreview,
  sanitizeDeadRouteRequests
} from '../server/aiMeeting.js';
import { initRoundPlaybook } from '../server/aiMemory.js';
import {
  buildRoamInteractionOptions,
  canChatMutually,
  cleanCompleteRoamLine,
  isAlreadyTogether,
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
import { buildTacticalOptions, interpretWhisperOrder } from '../server/aiTactical.js';
import { ManorGameEngine } from '../server/gameEngine.js';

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

  // Even stepping roam 1.5s while standing right next to prey -> Duck must NOT face-kill!
  let t = now;
  for (let i = 0; i < 45; i++) {
    t += 33;
    engine.step(0.033, t);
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

  // Kill occurs inside Observatory (x=540, y=180); nearListener is across solid wall in Library (x=720, y=180 -> 180px away, out of sight!)
  duck.x = 520;
  duck.y = 180;
  victim.x = 540;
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

  // Sample framedGoose -> move away -> activate morph -> kill victim in front of witness (open Dining Hall y=710)!
  morphling.x = 1220;
  morphling.y = 710;
  framedGoose.x = 1260;
  framedGoose.y = 710;
  const tSample = 1000 + (OPENING_KILL_LOCK_SEC + 2) * 1000;
  assert.equal(engine.sampleForMorph(morphling, framedGoose, tSample), true);
  assert.equal(engine.activateMorph(morphling, tSample + 500), true);

  // Move framedGoose far away so only disguised Morphling is at the crime scene
  framedGoose.x = 200;
  framedGoose.y = 1400;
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

  demo.x = 1000;
  demo.y = 220;
  firstVictim.x = 1040;
  firstVictim.y = 220;
  secondVictim.x = 1110;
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
  duck2.x = 1000;
  duck2.y = 220;
  goose.x = 1040;
  goose.y = 220;
  p5.x = 1100;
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

  demo.x = 1000;
  demo.y = 220;
  victimA.x = 1040;
  victimA.y = 220;
  bystanderB.x = 1110;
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

test('12-room Grand Manor has 18 spread tasks, 6 vents, 6 doors, 4 CCTV, 8 ZipZipPipe AI-girl skins, and concise AI speech', () => {
  assert.equal(ROOMS.length, 12, 'Grand Manor must have 12 rooms');
  assert.equal(TASKS.length, 18, 'Grand Manor must have 18 spread-out tasks');
  assert.equal(VENTS.length, 6, 'Grand Manor must have 6 vents across 2 loops');
  assert.equal(DOORS.length, 6, 'Grand Manor must have 6 lockable doors');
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
    x: 1800,
    y: 1200,
    lightsOut: false
  };
  const filteredKill = e.filterEventFor(killEv, goose.id, 20000);
  assert.equal(filteredKill.killerId, undefined, 'Living viewer must NOT receive killerId');
  assert.equal(filteredKill.victimId, undefined, 'Living viewer must NOT receive victimId');
  assert.equal(filteredKill.color, undefined, 'Living viewer must NOT receive victim color');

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

  // Dead / omniscient viewer receives full event
  goose.alive = false;
  assert.equal(e.filterEventFor(killEv, goose.id, 20000).killerId, bomber.id);
  goose.alive = true;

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
