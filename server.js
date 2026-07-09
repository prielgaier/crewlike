'use strict';
/* Crewlike — Among Us style multiplayer server.
   Authoritative for: rooms, roles, kills, reports, meetings, votes,
   task progress, sabotage, bots, win conditions.
   Clients own their own movement; the server validates it against the map. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { WebSocketServer } = require('ws');
const S = require('./public/shared.js');

const PORT = process.env.PORT || 3000;
const TICK_MS = 50;                 // 20 Hz
const SNAP_EVERY = 2;               // snapshots at 10 Hz
const EJECT_SCENE_MS = 6500;
const MEETING_RESULT_MS = 3500;     // votes revealed before eject scene
const START_INTRO_MS = 3500;

/* ---------------------------------- static ---------------------------------- */

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.png': 'image/png',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
};

const server = http.createServer((req, res) => {
  let urlPath;
  try { urlPath = decodeURIComponent((req.url || '/').split('?')[0]); }
  catch { res.writeHead(400); res.end('bad request'); return; } // malformed %-escape
  if (urlPath === '/') urlPath = '/index.html';
  const file = path.join(__dirname, 'public', path.normalize(urlPath).replace(/^([.][.][/\\])+/, ''));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); res.end(); return; }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); res.end('not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
});

/* ------------------------------- map waypoints ------------------------------- */
/* Build a graph over walkable rects: nodes are rect centers, and adjacent rects
   connect through the midpoint of their shared boundary. Bots BFS this graph. */

const RECTS = S.MAP;
const rectCenter = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

function sharedEdgeMid(a, b) {
  const x1 = Math.max(a.x, b.x), x2 = Math.min(a.x + a.w, b.x + b.w);
  const y1 = Math.max(a.y, b.y), y2 = Math.min(a.y + a.h, b.y + b.h);
  if (x1 > x2 || y1 > y2) return null;               // no contact
  if (x2 - x1 < 40 && y2 - y1 < 40) return null;      // corner touch — too narrow to walk
  return { x: (x1 + x2) / 2, y: (y1 + y2) / 2 };
}

const ADJ = new Map(); // rect index -> [{to, via:{x,y}}]
for (let i = 0; i < RECTS.length; i++) ADJ.set(i, []);
for (let i = 0; i < RECTS.length; i++) {
  for (let j = i + 1; j < RECTS.length; j++) {
    const mid = sharedEdgeMid(RECTS[i], RECTS[j]);
    if (mid) {
      ADJ.get(i).push({ to: j, via: mid });
      ADJ.get(j).push({ to: i, via: mid });
    }
  }
}

function rectIndexAt(x, y) {
  for (let i = 0; i < RECTS.length; i++) if (S.pointInRect(x, y, RECTS[i])) return i;
  return -1;
}

// Waypoint path between two points: [..., {x,y}] straight-line safe segments.
function findPath(fromX, fromY, toX, toY) {
  const a = rectIndexAt(fromX, fromY), b = rectIndexAt(toX, toY);
  if (a < 0 || b < 0) return null;
  if (a === b) return [{ x: toX, y: toY }];
  const prev = new Map([[a, null]]);
  const queue = [a];
  while (queue.length) {
    const cur = queue.shift();
    if (cur === b) break;
    for (const e of ADJ.get(cur)) {
      if (!prev.has(e.to)) { prev.set(e.to, { from: cur, via: e.via }); queue.push(e.to); }
    }
  }
  if (!prev.has(b)) return null;
  // Walk back: door midpoints + rect centers keep segments inside convex rects.
  const pts = [{ x: toX, y: toY }];
  let cur = b;
  while (prev.get(cur)) {
    const { from, via } = prev.get(cur);
    if (cur !== b) pts.push(rectCenter(RECTS[cur]));
    pts.push({ x: via.x, y: via.y });
    cur = from;
  }
  return pts.reverse();
}

const ROOM_RECTS = RECTS.filter((r) => r.room);

/* ---------------------------------- helpers ---------------------------------- */

const randId = () => crypto.randomBytes(8).toString('hex');
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
function makeCode() {
  let c = '';
  for (let i = 0; i < 4; i++) c += CODE_CHARS[(Math.random() * CODE_CHARS.length) | 0];
  return rooms.has(c) ? makeCode() : c;
}
const clampInt = (v, lo, hi, dflt) => {
  v = parseInt(v, 10);
  return Number.isFinite(v) ? Math.max(lo, Math.min(hi, v)) : dflt;
};
const sanitizeName = (n) =>
  String(n || '').replace(/[^\w \-'.!?]/g, '').trim().slice(0, 12) || 'Crewmate';

const BOT_NAMES = ['Byte', 'Pixel', 'Servo', 'Gizmo', 'Widget', 'Sprocket', 'Bolt', 'Chip', 'Diode', 'Rusty'];

/* ----------------------------------- rooms ----------------------------------- */

const rooms = new Map(); // code -> Room

function createRoom() {
  const room = {
    code: makeCode(),
    players: new Map(),        // id -> player
    hostId: null,
    phase: 'lobby',            // lobby | intro | play | meeting | end
    settings: { ...S.DEFAULT_SETTINGS },
    bodies: [],                // {id, victimId, color, name, x, y}
    meeting: null,
    sabotage: { lightsOut: false },
    taskTotal: 0,
    taskDone: 0,
    tick: 0,
    phaseTimer: 0,             // ms remaining for intro/eject transitions
    emergencyLockout: 0,       // ms until emergency button usable
  };
  rooms.set(room.code, room);
  return room;
}

function makePlayer(ws, name, colorId, isBot) {
  return {
    id: randId(),
    ws: ws || null,
    isBot: !!isBot,
    name,
    color: colorId,
    x: S.SPAWN_CENTER.x, y: S.SPAWN_CENTER.y,
    dir: 1, moving: false,
    alive: true,
    connected: true,
    role: 'crew',
    tasks: [],
    killCd: 0,                 // ms
    emergenciesLeft: 0,
    vote: undefined,           // undefined = not voted; null = skip; else id
    // bot state
    botPath: null, botWait: 0, botVoteAt: 0,
  };
}

function freeColor(room, wanted) {
  const used = new Set([...room.players.values()].map((p) => p.color));
  if (wanted && S.COLORS.some((c) => c.id === wanted) && !used.has(wanted)) return wanted;
  const c = S.COLORS.find((c) => !used.has(c.id));
  return c ? c.id : null;
}

function send(p, msg) {
  if (p.ws && p.ws.readyState === 1) p.ws.send(JSON.stringify(msg));
}
function broadcast(room, msg, filter) {
  const str = JSON.stringify(msg);
  for (const p of room.players.values()) {
    if (p.ws && p.ws.readyState === 1 && (!filter || filter(p))) p.ws.send(str);
  }
}

function lobbyState(room) {
  return {
    t: 'lobby',
    code: room.code,
    hostId: room.hostId,
    settings: room.settings,
    players: [...room.players.values()].map((p) => ({
      id: p.id, name: p.name, color: p.color, isBot: p.isBot,
    })),
  };
}

function publicPlayers(room) {
  return [...room.players.values()].map((p) => ({
    id: p.id, name: p.name, color: p.color, isBot: p.isBot, alive: p.alive, connected: p.connected,
  }));
}

/* -------------------------------- game control -------------------------------- */

function startGame(room) {
  const players = [...room.players.values()];
  const humans = players.filter((p) => !p.isBot);
  if (players.length < S.MIN_PLAYERS) return 'Need at least ' + S.MIN_PLAYERS + ' players (add bots!)';
  if (humans.length < 1) return 'Need a human player';

  room.phase = 'intro';
  room.phaseTimer = START_INTRO_MS;
  room.bodies = [];
  room.sabotage = { lightsOut: false, fixTimer: 0 };
  room.meeting = null;
  room.emergencyLockout = 10000;

  // Impostors are chosen among humans so bots stay simple.
  const nImp = Math.min(room.settings.impostors, Math.max(1, Math.floor((players.length - 1) / 2)), humans.length);
  const shuffled = [...humans].sort(() => Math.random() - 0.5);
  const impostorIds = new Set(shuffled.slice(0, nImp).map((p) => p.id));

  // Spawn everyone in a circle around the cafeteria table.
  players.forEach((p, i) => {
    const ang = (i / players.length) * Math.PI * 2;
    p.x = S.SPAWN_CENTER.x + Math.cos(ang) * 120;
    p.y = S.SPAWN_CENTER.y + Math.sin(ang) * 90;
    p.alive = true;
    p.role = impostorIds.has(p.id) ? 'impostor' : 'crew';
    p.killCd = room.settings.killCooldown * 1000;
    p.emergenciesLeft = room.settings.emergencies;
    p.vote = undefined;
    p.botPath = null; p.botWait = 1000 + Math.random() * 2000;
    // Tasks: impostors get fake ones (not counted), bots get none.
    p.tasks = [];
    if (!p.isBot) {
      const pool = [...S.STATIONS].sort(() => Math.random() - 0.5);
      p.tasks = pool.slice(0, room.settings.tasksPerPlayer).map((st) => ({
        id: st.id + ':' + p.id, stationId: st.id, type: st.type, name: st.name, room: st.room, done: false,
      }));
    }
  });

  // Task pool = human crew tasks only.
  room.taskTotal = players
    .filter((p) => !p.isBot && p.role === 'crew')
    .reduce((n, p) => n + p.tasks.length, 0);
  room.taskDone = 0;

  const impostorList = players.filter((p) => impostorIds.has(p.id)).map((p) => ({ id: p.id, name: p.name, color: p.color }));
  for (const p of players) {
    if (p.isBot) continue;
    send(p, {
      t: 'gameStart',
      you: p.id,
      x: p.x, y: p.y,
      role: p.role,
      impostors: p.role === 'impostor' ? impostorList : [],
      impostorCount: nImp,
      tasks: p.tasks,
      settings: room.settings,
      players: publicPlayers(room),
      taskTotal: room.taskTotal,
    });
  }
  return null;
}

function taskProgress(room) {
  return room.taskTotal > 0 ? room.taskDone / room.taskTotal : 0;
}

function checkWin(room, context) {
  if (room.phase === 'end' || room.phase === 'lobby') return true;
  const alive = [...room.players.values()].filter((p) => p.alive);
  const imps = alive.filter((p) => p.role === 'impostor').length;
  const crew = alive.length - imps;

  let winner = null, reason = '';
  if (room.taskTotal > 0 && room.taskDone >= room.taskTotal) {
    winner = 'crew'; reason = 'All tasks completed!';
  } else if (imps === 0) {
    winner = 'crew'; reason = 'All impostors were ejected!';
  } else if (imps >= crew && context !== 'start') {
    winner = 'impostor'; reason = 'The impostors took over the ship.';
  }
  if (!winner) return false;

  room.phase = 'end';
  const impostorList = [...room.players.values()]
    .filter((p) => p.role === 'impostor')
    .map((p) => ({ id: p.id, name: p.name, color: p.color }));
  broadcast(room, { t: 'gameOver', winner, reason, impostors: impostorList, players: publicPlayers(room) });
  return true;
}

function startMeeting(room, reporter, body) {
  room.phase = 'meeting';
  room.bodies = [];
  room.sabotage.lightsOut = false;
  room.meeting = {
    stage: 'discuss',
    timer: room.settings.discussTime * 1000,
    reporterId: reporter.id,
    bodyName: body ? body.name : null,
    bodyColor: body ? body.color : null,
    votes: new Map(),
  };
  for (const p of room.players.values()) {
    p.vote = undefined;
    p.moving = false;
    if (p.isBot && p.alive) p.botVoteAt = 3000 + Math.random() * (room.settings.voteTime * 1000 * 0.6);
  }
  broadcast(room, {
    t: 'meeting',
    reporterId: reporter.id,
    emergency: !body,
    bodyName: body ? body.name : null,
    bodyColor: body ? body.color : null,
    players: publicPlayers(room),
    discussTime: room.settings.discussTime,
    voteTime: room.settings.voteTime,
  });
}

function everyoneVoted(room) {
  return [...room.players.values()].filter((p) => p.alive).every((p) => p.vote !== undefined);
}

function endVoting(room) {
  const m = room.meeting;
  if (!m || m.stage === 'result') return;
  m.stage = 'result';

  // Tally. p.vote: null = skip, id = player. Non-voters count as skip.
  const counts = new Map(); // 'skip' or id -> n
  const voteList = [];      // {voterId, target: 'skip'|id|'none'}
  for (const p of room.players.values()) {
    if (!p.alive) continue;
    const target = p.vote === undefined ? 'none' : (p.vote === null ? 'skip' : p.vote);
    voteList.push({ voterId: p.id, target });
    const key = p.vote === undefined || p.vote === null ? 'skip' : p.vote;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  let best = null, bestN = -1, tie = false;
  for (const [key, n] of counts) {
    if (n > bestN) { best = key; bestN = n; tie = false; }
    else if (n === bestN) tie = true;
  }

  let ejected = null;
  if (!tie && best !== 'skip' && best !== null) {
    const p = room.players.get(best);
    if (p && p.alive) {
      p.alive = false;
      ejected = { id: p.id, name: p.name, color: p.color, wasImpostor: p.role === 'impostor' };
    }
  }

  const aliveImps = [...room.players.values()].filter((p) => p.alive && p.role === 'impostor').length;
  broadcast(room, {
    t: 'meetingEnd',
    votes: voteList,
    tie,
    skipped: !ejected && !tie,
    ejected,
    remainingImpostors: aliveImps,
  });
  if (ejected) {
    const p = room.players.get(ejected.id);
    if (p) send(p, { t: 'youDied', how: 'ejected' });
  }

  // Show results, then the eject cutscene, then resume play (handled in tick).
  room.phase = 'ejectScene';
  room.phaseTimer = MEETING_RESULT_MS + EJECT_SCENE_MS;
  room.meeting = null;
}

function resumePlay(room) {
  if (checkWin(room, 'afterMeeting')) return;
  room.phase = 'play';
  room.emergencyLockout = 10000;
  const players = [...room.players.values()];
  players.forEach((p, i) => {
    const ang = (i / players.length) * Math.PI * 2;
    p.x = S.SPAWN_CENTER.x + Math.cos(ang) * 120;
    p.y = S.SPAWN_CENTER.y + Math.sin(ang) * 90;
    p.killCd = room.settings.killCooldown * 1000;
    p.botPath = null; p.botWait = 500 + Math.random() * 1500;
  });
  // Per-player send so each client learns its own teleported position.
  const pub = publicPlayers(room);
  for (const p of players) send(p, { t: 'resume', players: pub, x: p.x, y: p.y });
}

function backToLobby(room) {
  room.phase = 'lobby';
  room.bodies = [];
  room.meeting = null;
  room.sabotage = { lightsOut: false };
  for (const [id, p] of [...room.players]) {
    // Drop anyone who left mid-game so they don't return as a phantom player
    // (still counted, still eligible to be picked impostor) in the next round.
    if (!p.connected) { room.players.delete(id); continue; }
    p.alive = true; p.role = 'crew'; p.tasks = [];
    p.x = S.SPAWN_CENTER.x; p.y = S.SPAWN_CENTER.y;
  }
  if (room.hostId && !room.players.has(room.hostId)) {
    const h = [...room.players.values()].find((p) => !p.isBot);
    room.hostId = h ? h.id : null;
  }
  broadcast(room, lobbyState(room));
}

/* ----------------------------------- bots ----------------------------------- */

function botPickDestination(bot) {
  // Wander to a random room, sometimes lingering at a task station there.
  const room = ROOM_RECTS[(Math.random() * ROOM_RECTS.length) | 0];
  const st = S.STATIONS.filter((s) => s.room === room.name);
  if (st.length && Math.random() < 0.5) {
    const s = st[(Math.random() * st.length) | 0];
    return { x: s.x, y: s.y };
  }
  return {
    x: room.x + 60 + Math.random() * (room.w - 120),
    y: room.y + 60 + Math.random() * (room.h - 120),
  };
}

function updateBot(room, bot, dtMs) {
  if (!bot.alive || room.phase !== 'play') { bot.moving = false; return; }
  if (bot.botWait > 0) { bot.botWait -= dtMs; bot.moving = false; return; }

  if (!bot.botPath || !bot.botPath.length) {
    const dest = botPickDestination(bot);
    bot.botPath = findPath(bot.x, bot.y, dest.x, dest.y);
    if (!bot.botPath) { bot.botWait = 1000; return; }
  }
  const speed = S.PLAYER_SPEED * 0.75 * (dtMs / 1000);
  const target = bot.botPath[0];
  const d = S.dist(bot.x, bot.y, target.x, target.y);
  if (d <= speed) {
    bot.x = target.x; bot.y = target.y;
    bot.botPath.shift();
    if (!bot.botPath.length) {
      bot.botPath = null;
      bot.botWait = 1500 + Math.random() * 4000; // "doing a task"
      bot.moving = false;
    }
  } else {
    const nx = (target.x - bot.x) / d, ny = (target.y - bot.y) / d;
    bot.x += nx * speed; bot.y += ny * speed;
    bot.dir = nx < 0 ? -1 : 1;
    bot.moving = true;
  }
}

function botVote(room, bot) {
  const candidates = [...room.players.values()].filter((p) => p.alive && p.id !== bot.id);
  // Bots lean toward skipping; otherwise accuse someone at random.
  bot.vote = Math.random() < 0.55 || !candidates.length
    ? null
    : candidates[(Math.random() * candidates.length) | 0].id;
  broadcast(room, { t: 'voted', voterId: bot.id });
}

/* --------------------------------- game tick --------------------------------- */

setInterval(() => {
  const now = Date.now();
  for (const room of rooms.values()) {
    // Measured dt: setInterval drifts (especially on Windows), and cooldowns,
    // meeting timers, and bot speed must track real time.
    const dt = Math.min(250, now - (room.lastTick || now));
    room.lastTick = now;
    try { tickRoom(room, dt); } catch (e) { console.error('tick error', e); }
  }
}, TICK_MS);

function tickRoom(room, dt) {
  room.tick++;

  if (room.phase === 'intro') {
    room.phaseTimer -= dt;
    if (room.phaseTimer <= 0) {
      room.phase = 'play';
      broadcast(room, { t: 'phase', phase: 'play' });
    }
    return;
  }

  if (room.phase === 'ejectScene') {
    room.phaseTimer -= dt;
    if (room.phaseTimer <= 0) resumePlay(room);
    return;
  }

  if (room.phase === 'meeting' && room.meeting) {
    const m = room.meeting;
    m.timer -= dt;
    // Bot votes come in during the voting stage.
    if (m.stage === 'vote') {
      for (const p of room.players.values()) {
        if (p.isBot && p.alive && p.vote === undefined) {
          p.botVoteAt -= dt;
          if (p.botVoteAt <= 0) botVote(room, p);
        }
      }
    }
    if (m.stage === 'discuss' && m.timer <= 0) {
      m.stage = 'vote';
      m.timer = room.settings.voteTime * 1000;
      broadcast(room, { t: 'votingStart', voteTime: room.settings.voteTime });
    } else if (m.stage === 'vote' && (m.timer <= 0 || everyoneVoted(room))) {
      endVoting(room);
    }
    return;
  }

  if (room.phase !== 'play') return;

  if (room.emergencyLockout > 0) room.emergencyLockout -= dt;

  for (const p of room.players.values()) {
    if (p.killCd > 0) p.killCd -= dt;
    if (p.isBot) updateBot(room, p, dt);
  }

  if (room.tick % SNAP_EVERY === 0) {
    // Ghosts are only visible to dead players — send two snapshot variants.
    const alivePlayers = [], ghostPlayers = [];
    for (const p of room.players.values()) {
      const snap = { id: p.id, x: Math.round(p.x), y: Math.round(p.y), dir: p.dir, moving: p.moving };
      (p.alive ? alivePlayers : ghostPlayers).push(snap);
    }
    const base = {
      t: 'snap',
      players: alivePlayers,
      bodies: room.bodies,
      taskDone: room.taskDone,
      taskTotal: room.taskTotal,
      lightsOut: room.sabotage.lightsOut,
      emergencyIn: Math.max(0, Math.ceil(room.emergencyLockout / 1000)),
    };
    broadcast(room, base, (p) => p.alive);
    if (ghostPlayers.length) {
      broadcast(room, { ...base, ghosts: ghostPlayers }, (p) => !p.alive);
    }
  }
}

/* -------------------------------- ws handling -------------------------------- */

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  let room = null;
  let me = null;

  const fail = (msg) => ws.send(JSON.stringify({ t: 'error', msg }));

  ws.on('message', (raw) => {
    let msg;
    try { msg = JSON.parse(raw); } catch { return; }
    if (typeof msg !== 'object' || !msg) return;

    try {
      handle(msg);
    } catch (e) {
      console.error('handler error', e);
    }
  });

  function handle(msg) {
    switch (msg.t) {
      case 'create': {
        if (room) return;
        room = createRoom();
        me = makePlayer(ws, sanitizeName(msg.name), null, false);
        me.color = freeColor(room, msg.color);
        room.players.set(me.id, me);
        room.hostId = me.id;
        send(me, { ...lobbyState(room), t: 'joined', you: me.id });
        break;
      }
      case 'join': {
        if (room) return;
        const code = String(msg.code || '').toUpperCase().trim();
        const r = rooms.get(code);
        if (!r) return fail('No game found with code ' + (code || '—'));
        if (r.phase !== 'lobby') return fail('That game is already in progress');
        if (r.players.size >= S.MAX_PLAYERS) return fail('That game is full');
        room = r;
        me = makePlayer(ws, sanitizeName(msg.name), null, false);
        const col = freeColor(room, msg.color);
        if (!col) { room = null; return fail('That game is full'); }
        me.color = col;
        room.players.set(me.id, me);
        send(me, { ...lobbyState(room), t: 'joined', you: me.id });
        broadcast(room, lobbyState(room));
        break;
      }
      case 'leave': {
        ws.close();
        break;
      }
    }

    if (!room || !me) return;

    switch (msg.t) {
      case 'setColor': {
        if (room.phase !== 'lobby') return;
        const col = freeColor(room, msg.color);
        if (col === msg.color) { me.color = col; broadcast(room, lobbyState(room)); }
        break;
      }
      case 'settings': {
        if (me.id !== room.hostId || room.phase !== 'lobby') return;
        const s = room.settings, i = msg.settings || {};
        s.impostors = clampInt(i.impostors, 1, 3, s.impostors);
        s.killCooldown = clampInt(i.killCooldown, 10, 60, s.killCooldown);
        s.discussTime = clampInt(i.discussTime, 15, 120, s.discussTime);
        s.voteTime = clampInt(i.voteTime, 15, 120, s.voteTime);
        s.tasksPerPlayer = clampInt(i.tasksPerPlayer, 3, 8, s.tasksPerPlayer);
        s.emergencies = clampInt(i.emergencies, 0, 3, s.emergencies);
        broadcast(room, lobbyState(room));
        break;
      }
      case 'addBot': {
        if (me.id !== room.hostId || room.phase !== 'lobby') return;
        if (room.players.size >= S.MAX_PLAYERS) return fail('Lobby is full');
        const used = new Set([...room.players.values()].map((p) => p.name));
        const name = 'BOT ' + (BOT_NAMES.find((n) => !used.has('BOT ' + n)) || 'X' + room.players.size);
        const bot = makePlayer(null, name, null, true);
        const col = freeColor(room, null);
        if (!col) return fail('No colors left');
        bot.color = col;
        room.players.set(bot.id, bot);
        broadcast(room, lobbyState(room));
        break;
      }
      case 'removeBot': {
        if (me.id !== room.hostId || room.phase !== 'lobby') return;
        const bot = [...room.players.values()].reverse().find((p) => p.isBot);
        if (bot) { room.players.delete(bot.id); broadcast(room, lobbyState(room)); }
        break;
      }
      case 'start': {
        if (me.id !== room.hostId || room.phase !== 'lobby') return;
        const err = startGame(room);
        if (err) fail(err);
        break;
      }
      case 'playAgain': {
        if (me.id !== room.hostId || room.phase !== 'end') return;
        backToLobby(room);
        break;
      }
      case 'pos': {
        if (room.phase !== 'play' && room.phase !== 'intro') return;
        const x = Number(msg.x), y = Number(msg.y);
        if (!Number.isFinite(x) || !Number.isFinite(y)) return;
        // Ghosts roam anywhere; the living must stay on the map.
        if (me.alive && !S.pointInMap(x, y)) return;
        me.x = x; me.y = y;
        me.dir = msg.dir === -1 ? -1 : 1;
        me.moving = !!msg.moving;
        break;
      }
      case 'kill': {
        if (room.phase !== 'play' || me.role !== 'impostor' || !me.alive || me.killCd > 0) return;
        const victim = room.players.get(msg.targetId);
        if (!victim || !victim.alive || victim.role === 'impostor') return;
        if (S.dist(me.x, me.y, victim.x, victim.y) > S.KILL_RANGE * 1.4) return; // latency slack
        victim.alive = false;
        me.killCd = room.settings.killCooldown * 1000;
        me.x = victim.x; me.y = victim.y; // snap to victim like the real game
        room.bodies.push({
          id: randId(), victimId: victim.id, name: victim.name, color: victim.color,
          x: victim.x, y: victim.y,
        });
        send(victim, { t: 'youDied', how: 'killed', by: me.id });
        broadcast(room, { t: 'kill', x: victim.x, y: victim.y, victimId: victim.id, killerId: me.id },
          (p) => p.id === me.id || p.id === victim.id);
        checkWin(room, 'kill');
        break;
      }
      case 'vent': {
        if (room.phase !== 'play' || me.role !== 'impostor' || !me.alive) return;
        const from = S.VENTS.find((v) => S.dist(me.x, me.y, v.x, v.y) <= S.VENT_RANGE * 1.5);
        const to = S.VENTS.find((v) => v.id === msg.to);
        if (!from || !to || from.net !== to.net || from.id === to.id) return;
        me.x = to.x; me.y = to.y;
        send(me, { t: 'vented', x: to.x, y: to.y });
        break;
      }
      case 'report': {
        if (room.phase !== 'play' || !me.alive) return;
        const body = room.bodies.find((b) => S.dist(me.x, me.y, b.x, b.y) <= S.REPORT_RANGE * 1.4);
        if (!body) return;
        startMeeting(room, me, body);
        break;
      }
      case 'button': {
        if (room.phase !== 'play' || !me.alive || me.emergenciesLeft <= 0) return;
        if (room.emergencyLockout > 0) return;
        if (room.sabotage.lightsOut) return;
        if (S.dist(me.x, me.y, S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y) > S.EMERGENCY_RANGE * 1.4) return;
        me.emergenciesLeft--;
        startMeeting(room, me, null);
        break;
      }
      case 'taskDone': {
        if (room.phase !== 'play' || me.role !== 'crew') return;
        const task = me.tasks.find((tk) => tk.id === msg.taskId);
        if (!task || task.done) return;
        const st = S.STATIONS.find((s) => s.id === task.stationId);
        if (!st || S.dist(me.x, me.y, st.x, st.y) > S.USE_RANGE * 2) return;
        task.done = true;
        if (!me.isBot) {
          room.taskDone++;
          broadcast(room, { t: 'taskProgress', done: room.taskDone, total: room.taskTotal });
          checkWin(room, 'task');
        }
        break;
      }
      case 'sabotage': {
        if (room.phase !== 'play' || me.role !== 'impostor' || !me.alive) return;
        if (msg.kind === 'lights' && !room.sabotage.lightsOut) {
          room.sabotage.lightsOut = true;
          broadcast(room, { t: 'sabotage', kind: 'lights', on: true });
        }
        break;
      }
      case 'fixLights': {
        if (room.phase !== 'play' || !me.alive || !room.sabotage.lightsOut) return;
        if (S.dist(me.x, me.y, S.LIGHTS_PANEL.x, S.LIGHTS_PANEL.y) > S.USE_RANGE * 2) return;
        room.sabotage.lightsOut = false;
        broadcast(room, { t: 'sabotage', kind: 'lights', on: false });
        break;
      }
      case 'chat': {
        if (room.phase !== 'meeting' || !me.alive) return;
        const text = String(msg.text || '').trim().slice(0, 120);
        if (!text) return;
        broadcast(room, { t: 'chat', from: me.id, name: me.name, color: me.color, text });
        break;
      }
      case 'vote': {
        if (room.phase !== 'meeting' || !room.meeting || room.meeting.stage !== 'vote') return;
        if (!me.alive || me.vote !== undefined) return;
        if (msg.target === 'skip') me.vote = null;
        else {
          const target = room.players.get(msg.target);
          if (!target || !target.alive) return;
          me.vote = target.id;
        }
        broadcast(room, { t: 'voted', voterId: me.id });
        if (everyoneVoted(room)) endVoting(room);
        break;
      }
    }
  }

  ws.on('close', () => {
    if (!room || !me) return;
    me.connected = false;
    me.ws = null;
    if (room.phase === 'lobby' || room.phase === 'end') {
      room.players.delete(me.id);
    } else {
      // Mid-game: they become a silent ghost (no body left behind).
      me.alive = false;
      // A departing crewmate can never finish their remaining tasks — remove
      // them from the pool so the task-completion win stays reachable.
      if (me.role === 'crew') {
        const undone = me.tasks.filter((tk) => !tk.done).length;
        if (undone > 0) {
          room.taskTotal = Math.max(room.taskDone, room.taskTotal - undone);
          broadcast(room, { t: 'taskProgress', done: room.taskDone, total: room.taskTotal });
        }
      }
      if (room.phase === 'meeting' && room.meeting) {
        if (me.vote === undefined) me.vote = null;
        if (everyoneVoted(room)) endVoting(room);
      }
      checkWin(room, 'disconnect');
    }
    const humansLeft = [...room.players.values()].some((p) => !p.isBot && p.connected);
    if (!humansLeft) { rooms.delete(room.code); return; }
    if (room.hostId === me.id) {
      const next = [...room.players.values()].find((p) => !p.isBot && p.connected);
      if (next) room.hostId = next.id;
    }
    if (room.phase === 'lobby') broadcast(room, lobbyState(room));
    else broadcast(room, { t: 'playerGone', id: me.id, players: publicPlayers(room), hostId: room.hostId });
  });
});

// Bind on all interfaces so cloud hosts (Render sets PORT) and LAN peers reach it.
server.listen(PORT, '0.0.0.0', () => {
  console.log('Crewlike server running on port ' + PORT);
});
