'use strict';
/* CREWLIKE client: rendering, input, prediction, minigames, meeting UI. */
(function () {
  const S = window.SHARED;
  const $ = (sel) => document.querySelector(sel);
  const colorHex = (id) => (S.COLORS.find((c) => c.id === id) || S.COLORS[0]).hex;

  const MEETING_RESULT_MS = 3500; // must match server
  const SNAP_MS = 100;

  /* ================================ audio ================================ */

  let actx = null;
  function audio() {
    if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { } }
    if (actx && actx.state === 'suspended') actx.resume();
    return actx;
  }
  function beep(freq, dur, type = 'square', vol = 0.08, slideTo = null, when = 0) {
    const ctx = audio(); if (!ctx) return;
    const t0 = ctx.currentTime + when;
    const o = ctx.createOscillator(), g = ctx.createGain();
    o.type = type; o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
    g.gain.setValueAtTime(vol, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(ctx.destination);
    o.start(t0); o.stop(t0 + dur + 0.05);
  }
  const snd = {
    click: () => beep(760, 0.05, 'square', 0.05),
    hover: () => beep(300, 0.03, 'sine', 0.02),
    task: () => { beep(660, 0.09, 'square', 0.06); beep(990, 0.14, 'square', 0.06, null, 0.09); },
    kill: () => { beep(240, 0.35, 'sawtooth', 0.14, 45); beep(90, 0.4, 'square', 0.09, 30, 0.05); },
    alarm: () => { for (let i = 0; i < 3; i++) { beep(520, 0.22, 'square', 0.09, null, i * 0.3); beep(392, 0.22, 'square', 0.09, null, i * 0.3 + 0.12); } },
    vote: () => beep(430, 0.06, 'triangle', 0.06),
    eject: () => beep(900, 1.1, 'sine', 0.07, 60),
    sab: () => { beep(180, 0.5, 'sawtooth', 0.08, 120); beep(180, 0.5, 'sawtooth', 0.08, 120, 0.55); },
    win: () => { [523, 659, 784, 1047].forEach((f, i) => beep(f, 0.28, 'triangle', 0.09, null, i * 0.14)); },
    lose: () => { [330, 262, 208, 165].forEach((f, i) => beep(f, 0.34, 'sawtooth', 0.05, null, i * 0.18)); },
    whoosh: () => beep(200, 0.25, 'sine', 0.08, 700),
  };

  /* ================================= net ================================= */

  let ws = null;
  function connect(onOpen) {
    const proto = location.protocol === 'https:' ? 'wss://' : 'ws://';
    ws = new WebSocket(proto + location.host);
    ws.onopen = onOpen;
    ws.onmessage = (ev) => { let m; try { m = JSON.parse(ev.data); } catch { return; } handleMsg(m); };
    ws.onclose = () => {
      if (state.screen !== 'home') {
        toast('Disconnected from server');
        setTimeout(() => location.reload(), 1500);
      }
      ws = null;
    };
  }
  function net(msg) { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); }

  /* ================================ state ================================ */

  const state = {
    screen: 'home',
    myId: null,
    hostId: null,
    code: null,
    settings: { ...S.DEFAULT_SETTINGS },
    roster: new Map(),            // id -> {name, color, isBot, alive}
    role: 'crew',
    impostorIds: new Set(),
    myTasks: [],
    alive: true,
    phase: 'lobby',
    // world
    me: { x: S.SPAWN_CENTER.x, y: S.SPAWN_CENTER.y, dir: 1, moving: false },
    remote: new Map(),            // id -> {x,y,fx,fy,tx,ty,dir,moving,snapAt}
    ghosts: new Map(),
    bodies: [],
    taskDone: 0, taskTotal: 0,
    lightsOut: false,
    emergencyIn: 0,
    emergenciesLeft: 1,
    killCdEnd: 0,
    sabCdEnd: 0,
    flashT: 0,
    // meeting
    meeting: null,                // {stage, endsAt, myVote, selected}
    // misc
    taskOpen: null,               // {taskId, cleanup}
    ventOpen: false,
    keys: {},
    lastPosSend: 0,
    preferColor: S.COLORS[(Math.random() * S.COLORS.length) | 0].id,
  };

  function toast(msg, info = false) {
    const el = $('#toast');
    el.textContent = msg;
    el.className = info ? 'info' : '';
    el.classList.remove('hidden');
    clearTimeout(toast._t);
    toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
  }

  function showScreen(name) {
    state.screen = name;
    for (const id of ['home', 'lobby', 'game']) {
      $('#screen-' + id).classList.toggle('hidden', id !== name);
    }
  }

  /* ============================ bean rendering ============================ */

  function drawBean(ctx, x, y, scale, hex, dir, walkPhase, opts = {}) {
    ctx.save();
    ctx.translate(x, y);
    ctx.scale(scale * (dir < 0 ? -1 : 1), scale);
    if (opts.ghost) ctx.globalAlpha = 0.55;

    const outline = '#0d1120';
    const bob = opts.ghost ? Math.sin(Date.now() / 300) * 2.5 : (walkPhase ? Math.abs(Math.sin(walkPhase)) * -2.2 : 0);
    ctx.translate(0, bob);

    if (!opts.ghost && !opts.dead) {
      // shadow
      ctx.fillStyle = 'rgba(0,0,0,.3)';
      ctx.beginPath(); ctx.ellipse(0, 22 - bob, 17, 5, 0, 0, 7); ctx.fill();
      // legs
      const lo = walkPhase ? Math.sin(walkPhase) * 6 : 0;
      ctx.fillStyle = hex; ctx.strokeStyle = outline; ctx.lineWidth = 3;
      roundRectPath(ctx, -13, 8 + Math.max(0, -lo) * 0.6, 11, 14 + lo * 0.5, 4); ctx.fill(); ctx.stroke();
      roundRectPath(ctx, 2, 8 + Math.max(0, lo) * 0.6, 11, 14 - lo * 0.5, 4); ctx.fill(); ctx.stroke();
    }

    // backpack
    ctx.fillStyle = shade(hex, -28); ctx.strokeStyle = outline; ctx.lineWidth = 3;
    roundRectPath(ctx, -22, -12, 10, 22, 4); ctx.fill(); ctx.stroke();

    // body
    ctx.fillStyle = hex;
    ctx.beginPath();
    ctx.moveTo(-14, 12);
    ctx.lineTo(-14, -8);
    ctx.quadraticCurveTo(-14, -22, 0, -22);
    ctx.quadraticCurveTo(14, -22, 14, -6);
    ctx.lineTo(14, 12);
    ctx.quadraticCurveTo(14, 16, 9, 16);
    ctx.lineTo(-9, 16);
    ctx.quadraticCurveTo(-14, 16, -14, 12);
    ctx.closePath();
    ctx.fill(); ctx.stroke();
    // body shine
    ctx.fillStyle = 'rgba(255,255,255,.22)';
    ctx.beginPath(); ctx.ellipse(-6, -14, 5, 3, -0.5, 0, 7); ctx.fill();

    // visor
    ctx.fillStyle = opts.dead ? '#6a7686' : '#9cd8e8';
    ctx.strokeStyle = outline;
    ctx.beginPath(); ctx.ellipse(6, -11, 9, 6.5, -0.12, 0, 7); ctx.fill(); ctx.stroke();
    ctx.fillStyle = 'rgba(255,255,255,.55)';
    ctx.beginPath(); ctx.ellipse(4, -13, 4, 2, -0.2, 0, 7); ctx.fill();

    if (opts.ghost) {
      // wavy ghost tail
      ctx.fillStyle = hex; ctx.strokeStyle = outline; ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(-14, 8);
      const w = Date.now() / 150;
      ctx.quadraticCurveTo(-9, 18 + Math.sin(w) * 3, -5, 12);
      ctx.quadraticCurveTo(0, 20 + Math.cos(w) * 3, 5, 12);
      ctx.quadraticCurveTo(9, 18 + Math.sin(w + 1) * 3, 14, 8);
      ctx.lineTo(14, 4); ctx.lineTo(-14, 4);
      ctx.closePath(); ctx.fill(); ctx.stroke();
    }
    ctx.restore();
  }

  function drawCorpse(ctx, x, y, hex) {
    ctx.save();
    ctx.translate(x, y);
    const outline = '#0d1120';
    ctx.fillStyle = 'rgba(0,0,0,.3)';
    ctx.beginPath(); ctx.ellipse(0, 14, 22, 6, 0, 0, 7); ctx.fill();
    // lower half of a bean, tipped over
    ctx.rotate(-0.1);
    ctx.fillStyle = hex; ctx.strokeStyle = outline; ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-18, 12);
    ctx.quadraticCurveTo(-20, -2, -8, -4);
    ctx.lineTo(10, -4);
    ctx.quadraticCurveTo(20, -4, 20, 6);
    ctx.lineTo(20, 12);
    ctx.closePath(); ctx.fill(); ctx.stroke();
    // bone
    ctx.fillStyle = '#e8ecf5'; ctx.strokeStyle = outline; ctx.lineWidth = 2.5;
    roundRectPath(ctx, -4, -16, 7, 14, 3); ctx.fill(); ctx.stroke();
    ctx.beginPath();
    ctx.arc(-3, -17, 4, 0, 7); ctx.arc(4, -17, 4, 0, 7);
    ctx.fill(); ctx.stroke();
    ctx.restore();
  }

  function roundRectPath(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.arcTo(x + w, y, x + w, y + h, r);
    ctx.arcTo(x + w, y + h, x, y + h, r);
    ctx.arcTo(x, y + h, x, y, r);
    ctx.arcTo(x, y, x + w, y, r);
    ctx.closePath();
  }

  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16);
    const r = Math.max(0, Math.min(255, (n >> 16) + amt));
    const g = Math.max(0, Math.min(255, ((n >> 8) & 255) + amt));
    const b = Math.max(0, Math.min(255, (n & 255) + amt));
    return `rgb(${r},${g},${b})`;
  }

  /* ============================== home screen ============================== */

  function buildColorPicker() {
    const el = $('#color-picker');
    el.innerHTML = '';
    for (const c of S.COLORS) {
      const d = document.createElement('div');
      d.className = 'color-swatch' + (c.id === state.preferColor ? ' sel' : '');
      d.style.background = c.hex;
      d.title = c.name;
      d.onclick = () => {
        snd.click();
        state.preferColor = c.id;
        el.querySelectorAll('.color-swatch').forEach((s) => s.classList.remove('sel'));
        d.classList.add('sel');
      };
      el.appendChild(d);
    }
  }

  function paradeLoop() {
    const cv = $('#parade');
    if (!cv) return;
    const ctx = cv.getContext('2d');
    const beans = [];
    for (let i = 0; i < 6; i++) {
      beans.push({
        x: Math.random() * 900, speed: 40 + Math.random() * 50,
        color: S.COLORS[(Math.random() * S.COLORS.length) | 0].hex,
        scale: 1 + Math.random() * 0.5,
      });
    }
    let last = performance.now();
    (function frame(now) {
      if (state.screen === 'home') {
        const dt = Math.min(0.05, (now - last) / 1000);
        ctx.clearRect(0, 0, 900, 120);
        for (const b of beans) {
          b.x += b.speed * dt;
          if (b.x > 950) { b.x = -60; b.color = S.COLORS[(Math.random() * S.COLORS.length) | 0].hex; }
          drawBean(ctx, b.x, 70, b.scale * 1.4, b.color, 1, now / 90);
        }
      }
      last = now;
      requestAnimationFrame(frame);
    })(last);
  }

  $('#btn-create').onclick = () => {
    snd.click();
    const name = $('#name-input').value.trim();
    if (!name) return toast('Enter a name first');
    connect(() => net({ t: 'create', name, color: state.preferColor }));
  };
  $('#btn-join').onclick = () => {
    snd.click();
    const name = $('#name-input').value.trim();
    const code = $('#code-input').value.trim().toUpperCase();
    if (!name) return toast('Enter a name first');
    if (code.length !== 4) return toast('Enter the 4-letter game code');
    connect(() => net({ t: 'join', code, name, color: state.preferColor }));
  };
  $('#code-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-join').click(); });
  $('#name-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('#btn-create').click(); });

  /* ============================== lobby screen ============================== */

  const SETTING_DEFS = [
    { key: 'impostors', label: 'Impostors', min: 1, max: 3 },
    { key: 'tasksPerPlayer', label: 'Tasks per player', min: 3, max: 8 },
    { key: 'killCooldown', label: 'Kill cooldown (s)', min: 10, max: 60, step: 5 },
    { key: 'discussTime', label: 'Discussion (s)', min: 15, max: 120, step: 5 },
    { key: 'voteTime', label: 'Voting (s)', min: 15, max: 120, step: 5 },
    { key: 'emergencies', label: 'Emergency meetings', min: 0, max: 3 },
  ];

  function renderLobby(msg) {
    state.code = msg.code;
    state.hostId = msg.hostId;
    state.settings = msg.settings;
    state.roster = new Map(msg.players.map((p) => [p.id, { ...p, alive: true }]));
    const isHost = state.myId === state.hostId;

    $('#lobby-code').textContent = msg.code.split('').join(' ');
    $('#lobby-n').textContent = msg.players.length;

    const list = $('#lobby-players');
    list.innerHTML = '';
    for (const p of msg.players) {
      const row = document.createElement('div');
      row.className = 'lobby-player';
      const cv = document.createElement('canvas');
      cv.className = 'mini-bean'; cv.width = 40; cv.height = 48;
      drawBean(cv.getContext('2d'), 20, 26, 0.85, colorHex(p.color), 1, 0);
      row.appendChild(cv);
      const who = document.createElement('span');
      who.className = 'who'; who.textContent = p.name;
      row.appendChild(who);
      if (p.id === msg.hostId) { const t = document.createElement('span'); t.className = 'tag'; t.textContent = 'HOST'; row.appendChild(t); }
      if (p.isBot) { const t = document.createElement('span'); t.className = 'tag bot'; t.textContent = 'BOT'; row.appendChild(t); }
      list.appendChild(row);
    }

    const st = $('#lobby-settings');
    st.innerHTML = '';
    for (const def of SETTING_DEFS) {
      const row = document.createElement('div');
      row.className = 'setting-row';
      const lbl = document.createElement('span'); lbl.textContent = def.label;
      row.appendChild(lbl);
      const ctl = document.createElement('div'); ctl.className = 'setting-ctl';
      const val = document.createElement('span'); val.className = 'val';
      val.textContent = state.settings[def.key];
      if (isHost) {
        const mk = (txt, delta) => {
          const b = document.createElement('button');
          b.className = 'step-btn'; b.textContent = txt;
          b.disabled = state.settings[def.key] + delta < def.min || state.settings[def.key] + delta > def.max;
          b.onclick = () => {
            // Compute from the live value and apply optimistically so rapid
            // clicks accumulate instead of both sending the same stale target
            // (the server broadcast that would refresh us lags behind).
            const next = Math.max(def.min, Math.min(def.max, state.settings[def.key] + delta));
            if (next === state.settings[def.key]) return;
            snd.click();
            state.settings[def.key] = next;
            val.textContent = next;
            net({ t: 'settings', settings: { ...state.settings } });
          };
          return b;
        };
        ctl.appendChild(mk('−', -(def.step || 1)));
        ctl.appendChild(val);
        ctl.appendChild(mk('+', def.step || 1));
      } else {
        ctl.appendChild(val);
      }
      row.appendChild(ctl);
      st.appendChild(row);
    }

    $('#btn-add-bot').classList.toggle('hidden', !isHost);
    $('#btn-remove-bot').classList.toggle('hidden', !isHost);
    $('#btn-start').classList.toggle('hidden', !isHost);
    $('#waiting-host').classList.toggle('hidden', isHost);
    showScreen('lobby');
  }

  $('#btn-add-bot').onclick = () => { snd.click(); net({ t: 'addBot' }); };
  $('#btn-remove-bot').onclick = () => { snd.click(); net({ t: 'removeBot' }); };
  $('#btn-start').onclick = () => { snd.click(); net({ t: 'start' }); };
  $('#btn-leave').onclick = () => { location.reload(); };
  $('#lobby-code').onclick = () => {
    navigator.clipboard && navigator.clipboard.writeText(state.code).then(() => toast('Code copied!', true));
  };

  /* ============================== message hub ============================== */

  function handleMsg(m) {
    switch (m.t) {
      case 'joined':
        state.myId = m.you;
        renderLobby(m);
        toast('Welcome aboard, ' + (state.roster.get(state.myId) || {}).name + '!', true);
        break;
      case 'lobby':
        if (state.screen === 'game') hideAllOverlays();
        renderLobby(m);
        break;
      case 'error':
        toast(m.msg);
        if (state.screen === 'home' && ws) { ws.onclose = null; ws.close(); ws = null; }
        break;
      case 'gameStart': onGameStart(m); break;
      case 'phase':
        if (m.phase === 'play') {
          state.phase = 'play';
          // Server only counts kill cooldown during play, so align our timer to
          // the end of the intro rather than to gameStart receipt.
          state.killCdEnd = Date.now() + state.settings.killCooldown * 1000;
          $('#overlay-intro').classList.add('hidden');
        }
        break;
      case 'snap': onSnap(m); break;
      case 'kill': onKill(m); break;
      case 'youDied': onYouDied(m); break;
      case 'vented':
        state.me.x = m.x; state.me.y = m.y;
        snd.whoosh();
        break;
      case 'taskProgress':
        state.taskDone = m.done; state.taskTotal = m.total;
        updateTaskBar();
        break;
      case 'sabotage':
        state.lightsOut = m.kind === 'lights' && m.on;
        $('#sabotage-banner').classList.toggle('hidden', !state.lightsOut || state.role === 'impostor' || !state.alive);
        if (m.on) snd.sab(); else if (state.phase === 'play') snd.task();
        break;
      case 'meeting': onMeeting(m); break;
      case 'votingStart': onVotingStart(m); break;
      case 'voted': onVoted(m); break;
      case 'chat': addChat(m); break;
      case 'meetingEnd': onMeetingEnd(m); break;
      case 'resume': onResume(m); break;
      case 'gameOver': onGameOver(m); break;
      case 'playerGone':
        state.hostId = m.hostId;
        for (const p of m.players) {
          const r = state.roster.get(p.id);
          if (r) { r.alive = p.alive; r.connected = p.connected; }
        }
        state.remote.delete(m.id);
        state.ghosts.delete(m.id);
        // A departed player must stop being votable, and host migration must
        // hand the new host the controls that were bound at overlay-open time.
        if (state.meeting) renderMeetingCards();
        if (state.phase === 'end') refreshEndControls();
        break;
    }
  }

  /* ============================== game start ============================== */

  function onGameStart(m) {
    state.role = m.role;
    state.impostorIds = new Set(m.impostors.map((i) => i.id));
    state.myTasks = m.tasks;
    state.alive = true;
    state.phase = 'intro';
    state.settings = m.settings;
    state.roster = new Map(m.players.map((p) => [p.id, { ...p }]));
    state.taskDone = 0; state.taskTotal = m.taskTotal;
    state.bodies = [];
    state.remote.clear(); state.ghosts.clear();
    state.lightsOut = false;
    state.emergenciesLeft = m.settings.emergencies;
    state.killCdEnd = Date.now() + m.settings.killCooldown * 1000;
    state.sabCdEnd = 0;
    state.me.x = m.x; state.me.y = m.y;
    state.meeting = null;
    closeTask(); closeVent();
    hideAllOverlays();
    $('#dead-banner').classList.add('hidden');
    $('#sabotage-banner').classList.add('hidden');

    // role chip + task list
    const chip = $('#hud-role-chip');
    chip.className = m.role;
    chip.textContent = m.role === 'impostor' ? 'IMPOSTOR' : 'CREWMATE';
    renderTaskList();
    updateTaskBar();
    buildHudButtons();

    // intro overlay
    const isImp = m.role === 'impostor';
    $('#intro-role').textContent = isImp ? 'IMPOSTOR' : 'CREWMATE';
    $('#intro-role').className = isImp ? 'impostor' : 'crew';
    $('#intro-sub').textContent = isImp
      ? (m.impostors.length > 1
        ? 'You and ' + m.impostors.filter((i) => i.id !== state.myId).map((i) => i.name).join(', ') + ' — kill the crew. Don\'t get caught.'
        : 'Kill the crew. Sabotage. Don\'t get caught.')
      : 'There ' + (m.impostorCount === 1 ? 'is 1 impostor' : 'are ' + m.impostorCount + ' impostors') + ' among us. Finish tasks. Trust no one.';
    const bc = $('#intro-beans');
    const bctx = bc.getContext('2d');
    bctx.clearRect(0, 0, bc.width, bc.height);
    const shown = isImp ? m.impostors : m.players;
    const step = Math.min(110, bc.width / (shown.length + 1));
    shown.forEach((p, i) => {
      const x = bc.width / 2 + (i - (shown.length - 1) / 2) * step;
      drawBean(bctx, x, 90, p.id === state.myId ? 2.2 : 1.8, colorHex(p.color), 1, 0);
      bctx.fillStyle = '#dfe9ff'; bctx.font = '12px "Chakra Petch"'; bctx.textAlign = 'center';
      bctx.fillText(p.name, x, 130);
    });
    $('#overlay-intro').classList.remove('hidden');
    snd.alarm();
    showScreen('game');
    resizeCanvas();
  }

  function renderTaskList() {
    const el = $('#hud-tasks');
    const isImp = state.role === 'impostor';
    let html = '<div class="t-head">' + (isImp ? 'FAKE TASKS' : 'TASKS') + '</div>';
    if (isImp) html += '<div class="t-item fake-note">blend in — these do nothing</div>';
    for (const t of state.myTasks) {
      html += `<div class="t-item ${t.done ? 'done' : ''}"><span class="t-room">${t.room}</span>: ${t.name}</div>`;
    }
    el.innerHTML = html;
  }

  function updateTaskBar() {
    const pct = state.taskTotal > 0 ? (state.taskDone / state.taskTotal) * 100 : 0;
    $('#task-bar-fill').style.width = pct + '%';
  }

  /* =============================== HUD buttons =============================== */

  const HUD_BTNS = [
    { id: 'use', label: 'USE', key: 'E', cls: '' },
    { id: 'fix', label: 'FIX', key: 'E', cls: 'warn' },
    { id: 'meeting', label: 'MEETING', key: 'E', cls: 'warn' },
    { id: 'report', label: 'REPORT', key: 'R', cls: 'warn' },
    { id: 'kill', label: 'KILL', key: 'Q', cls: 'kill' },
    { id: 'vent', label: 'VENT', key: 'F', cls: 'kill' },
    { id: 'sabotage', label: 'LIGHTS', key: 'X', cls: 'kill' },
  ];
  const hudEls = {};

  function buildHudButtons() {
    const wrap = $('#hud-buttons');
    wrap.innerHTML = '';
    const isImp = state.role === 'impostor';
    for (const def of HUD_BTNS) {
      if (!isImp && ['kill', 'vent', 'sabotage'].includes(def.id)) continue;
      const b = document.createElement('button');
      b.className = 'hud-btn ' + def.cls;
      b.id = 'hud-' + def.id;
      b.innerHTML = `${def.label}<small>[${def.key}]</small><span class="cd hidden"></span>`;
      b.onclick = () => doAction(def.id);
      wrap.appendChild(b);
      hudEls[def.id] = b;
    }
  }

  // Proximity checks — recomputed every frame.
  function actionTargets() {
    const out = { use: null, fix: false, meeting: false, report: null, kill: null, vent: null };
    if (state.phase !== 'play') return out;
    const { x, y } = state.me;

    if (state.alive) {
      // nearest body
      let bd = null, bdD = S.REPORT_RANGE;
      for (const b of state.bodies) {
        const d = S.dist(x, y, b.x, b.y);
        if (d < bdD) { bd = b; bdD = d; }
      }
      out.report = bd;
      // emergency button
      out.meeting = !state.lightsOut && state.emergenciesLeft > 0 && state.emergencyIn <= 0 &&
        S.dist(x, y, S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y) <= S.EMERGENCY_RANGE;
      // lights panel
      out.fix = state.lightsOut && S.dist(x, y, S.LIGHTS_PANEL.x, S.LIGHTS_PANEL.y) <= S.USE_RANGE * 1.4;
    }

    // nearest incomplete own task station (ghosts can too, if crew)
    if (state.role === 'crew' || state.alive) {
      let st = null, stD = S.USE_RANGE;
      for (const t of state.myTasks) {
        if (t.done) continue;
        const s = S.STATIONS.find((s2) => s2.id === t.stationId);
        if (!s) continue;
        const d = S.dist(x, y, s.x, s.y);
        if (d < stD) { st = t; stD = d; }
      }
      out.use = st;
    }

    if (state.role === 'impostor' && state.alive) {
      // nearest living non-impostor
      let k = null, kD = S.KILL_RANGE;
      for (const [id, r] of state.remote) {
        if (state.impostorIds.has(id)) continue;
        const ro = state.roster.get(id);
        if (!ro || !ro.alive) continue;
        const d = S.dist(x, y, r.x, r.y);
        if (d < kD) { k = id; kD = d; }
      }
      out.kill = k;
      // nearest vent
      let v = null, vD = S.VENT_RANGE;
      for (const vent of S.VENTS) {
        const d = S.dist(x, y, vent.x, vent.y);
        if (d < vD) { v = vent; vD = d; }
      }
      out.vent = v;
    }
    return out;
  }

  function updateHud(targets) {
    const now = Date.now();
    const set = (id, on, cdText) => {
      const el = hudEls[id];
      if (!el) return;
      el.classList.toggle('on', !!on);
      const cd = el.querySelector('.cd');
      if (cdText) { cd.textContent = cdText; cd.classList.remove('hidden'); }
      else cd.classList.add('hidden');
    };
    set('use', targets.use && !state.taskOpen);
    set('fix', targets.fix);
    set('meeting', targets.meeting);
    set('report', targets.report);
    if (hudEls.fix) hudEls.fix.style.display = targets.fix ? '' : 'none';
    if (hudEls.meeting) hudEls.meeting.style.display = targets.meeting ? '' : 'none';
    if (state.role === 'impostor') {
      const killCd = Math.ceil((state.killCdEnd - now) / 1000);
      set('kill', targets.kill && killCd <= 0 && state.alive, killCd > 0 && state.alive ? killCd : null);
      set('vent', targets.vent && state.alive);
      const sabCd = Math.ceil((state.sabCdEnd - now) / 1000);
      set('sabotage', !state.lightsOut && sabCd <= 0 && state.alive, sabCd > 0 ? sabCd : null);
    }
  }

  function doAction(id) {
    if (state.phase !== 'play') return;
    const t = actionTargets();
    switch (id) {
      case 'use':
        if (t.use && !state.taskOpen) openTask(t.use);
        else if (t.fix) doAction('fix');
        else if (t.meeting) doAction('meeting');
        break;
      case 'fix':
        if (t.fix) { snd.click(); openLightsFix(); }
        break;
      case 'meeting':
        if (t.meeting) { snd.click(); net({ t: 'button' }); }
        break;
      case 'report':
        if (t.report) net({ t: 'report' });
        break;
      case 'kill':
        if (t.kill && Date.now() >= state.killCdEnd) net({ t: 'kill', targetId: t.kill });
        break;
      case 'vent': {
        if (!t.vent) return;
        const other = S.VENTS.find((v) => v.net === t.vent.net && v.id !== t.vent.id);
        if (other) { net({ t: 'vent', to: other.id }); }
        break;
      }
      case 'sabotage':
        if (!state.lightsOut && Date.now() >= state.sabCdEnd) {
          state.sabCdEnd = Date.now() + 30000;
          net({ t: 'sabotage', kind: 'lights' });
        }
        break;
    }
  }
  function closeVent() { state.ventOpen = false; }

  /* ============================== snapshots ============================== */

  function onSnap(m) {
    const now = performance.now();
    const seen = new Set();
    for (const p of m.players) {
      seen.add(p.id);
      if (p.id === state.myId) continue;
      upsertRemote(state.remote, p, now);
    }
    for (const [id] of state.remote) if (!seen.has(id)) state.remote.delete(id);

    state.ghosts.clear();
    if (m.ghosts) {
      for (const g of m.ghosts) {
        if (g.id === state.myId) continue;
        upsertRemote(state.ghosts, g, now);
      }
    }

    state.bodies = m.bodies || [];
    state.lightsOut = m.lightsOut;
    state.emergencyIn = m.emergencyIn || 0;
    if (m.taskTotal !== undefined && (m.taskDone !== state.taskDone || m.taskTotal !== state.taskTotal)) {
      state.taskDone = m.taskDone; state.taskTotal = m.taskTotal;
      updateTaskBar();
    }
    $('#sabotage-banner').classList.toggle('hidden', !state.lightsOut || state.role === 'impostor' || !state.alive);
  }

  function upsertRemote(map, p, now) {
    let r = map.get(p.id);
    if (!r) {
      r = { x: p.x, y: p.y, fx: p.x, fy: p.y, tx: p.x, ty: p.y, dir: p.dir, moving: false, snapAt: now, walk: Math.random() * 7 };
      map.set(p.id, r);
    } else {
      r.fx = r.x; r.fy = r.y;
      r.tx = p.x; r.ty = p.y;
      r.snapAt = now;
      r.dir = p.dir; r.moving = p.moving;
    }
  }

  function lerpRemotes(now) {
    for (const map of [state.remote, state.ghosts]) {
      for (const r of map.values()) {
        const t = Math.min(1, (now - r.snapAt) / SNAP_MS);
        r.x = r.fx + (r.tx - r.fx) * t;
        r.y = r.fy + (r.ty - r.fy) * t;
        if (r.moving) r.walk += 0.25;
      }
    }
  }

  /* ============================== kill / death ============================== */

  function onKill(m) {
    snd.kill();
    state.flashT = 1;
    if (m.killerId === state.myId) {
      state.me.x = m.x; state.me.y = m.y;
      state.killCdEnd = Date.now() + state.settings.killCooldown * 1000;
    }
  }

  function onYouDied(m) {
    state.alive = false;
    const r = state.roster.get(state.myId);
    if (r) r.alive = false;
    $('#dead-banner').classList.remove('hidden');
    $('#sabotage-banner').classList.add('hidden');
    if (m.how === 'killed') { snd.kill(); state.flashT = 1; }
    closeTask();
  }

  /* ============================== meetings ============================== */

  let meetingTimerIv = null;

  function onMeeting(m) {
    closeTask();
    state.phase = 'meeting';
    state.bodies = [];
    state.lightsOut = false;
    state.emergenciesLeft = state.roster.get(state.myId) && m.reporterId === state.myId && m.emergency
      ? state.emergenciesLeft - 1 : state.emergenciesLeft;
    for (const p of m.players) {
      const r = state.roster.get(p.id);
      if (r) { r.alive = p.alive; r.connected = p.connected; }
    }
    state.meeting = {
      stage: 'discuss',
      endsAt: Date.now() + m.discussTime * 1000,
      voteTime: m.voteTime,
      myVote: undefined,
      selected: null,
      reporterId: m.reporterId,
      votedSet: new Set(),
    };
    $('#meeting-title').textContent = m.emergency ? 'EMERGENCY MEETING' : 'DEAD BODY REPORTED';
    $('#chat-log').innerHTML = '';
    const rep = state.roster.get(m.reporterId);
    addChat({
      sys: true,
      text: m.emergency
        ? `${rep ? rep.name : '???'} called an emergency meeting`
        : `${rep ? rep.name : '???'} found ${m.bodyName || 'a body'}'s body!`,
    });
    $('#chat-input').disabled = !state.alive;
    $('#chat-input').placeholder = state.alive ? 'say something…' : 'the dead cannot speak';
    $('#btn-skip-vote').disabled = true;
    $('#meeting-hint').textContent = 'Discussion — voting opens soon…';
    renderMeetingCards();
    $('#overlay-meeting').classList.remove('hidden');
    $('#sabotage-banner').classList.add('hidden');
    snd.alarm();

    clearInterval(meetingTimerIv);
    meetingTimerIv = setInterval(updateMeetingTimer, 250);
    updateMeetingTimer();
  }

  function updateMeetingTimer() {
    if (!state.meeting) return;
    const el = $('#meeting-timer');
    const s = Math.max(0, Math.ceil((state.meeting.endsAt - Date.now()) / 1000));
    if (state.meeting.stage === 'discuss') {
      el.textContent = 'DISCUSS ' + s + 's';
      el.className = 'meeting-timer';
    } else if (state.meeting.stage === 'vote') {
      el.textContent = 'VOTE ' + s + 's';
      el.className = 'meeting-timer vote';
    } else {
      el.textContent = '';
    }
  }

  function renderMeetingCards(results) {
    const wrap = $('#meeting-cards');
    wrap.innerHTML = '';
    const m = state.meeting;
    const canVote = m && m.stage === 'vote' && state.alive && m.myVote === undefined;

    for (const [id, p] of state.roster) {
      const card = document.createElement('div');
      card.className = 'meet-card' + (p.alive ? '' : ' dead');
      const cv = document.createElement('canvas');
      cv.className = 'mini-bean'; cv.width = 40; cv.height = 48;
      drawBean(cv.getContext('2d'), 20, 26, 0.85, colorHex(p.color), 1, 0, { dead: !p.alive });
      card.appendChild(cv);

      const who = document.createElement('div');
      who.className = 'who';
      who.innerHTML = p.name + (id === state.myId ? ' <small>(you)</small>' : '') + (p.alive ? '' : '<small>DEAD</small>');
      // impostors see fellow impostors marked
      if (state.role === 'impostor' && state.impostorIds.has(id) && id !== state.myId) {
        who.innerHTML += '<small style="color:var(--red)">IMPOSTOR</small>';
      }
      card.appendChild(who);

      if (m && m.reporterId === id && !results) {
        const chip = document.createElement('span');
        chip.className = 'reporter-chip'; chip.textContent = 'REPORTER';
        card.appendChild(chip);
      }

      if (results) {
        // reveal votes against this player
        const votes = results.votes.filter((v) => v.target === id);
        if (votes.length) {
          const row = document.createElement('div');
          row.className = 'vote-row';
          for (const v of votes) {
            const voter = state.roster.get(v.voterId);
            const pip = document.createElement('canvas');
            pip.className = 'vote-pip'; pip.width = 22; pip.height = 26;
            drawBean(pip.getContext('2d'), 11, 14, 0.45, voter ? colorHex(voter.color) : '#888', 1, 0);
            pip.title = voter ? voter.name : '?';
            row.appendChild(pip);
          }
          who.appendChild(row);
        }
      } else if (m && m.votedSet.has(id)) {
        const chip = document.createElement('span');
        chip.className = 'voted-chip'; chip.textContent = 'VOTED';
        card.appendChild(chip);
      }

      if (canVote && p.alive && !results) {
        card.classList.add('votable');
        card.onclick = () => {
          if (m.myVote !== undefined) return;
          snd.click();
          m.selected = m.selected === id ? null : id;
          renderMeetingCards();
        };
        if (m.selected === id) {
          card.classList.add('selected');
          const conf = document.createElement('div');
          conf.className = 'confirm';
          const yes = document.createElement('button');
          yes.className = 'yes'; yes.textContent = '✓';
          yes.onclick = (e) => { e.stopPropagation(); castVote(id); };
          const no = document.createElement('button');
          no.className = 'no'; no.textContent = '✕';
          no.onclick = (e) => { e.stopPropagation(); m.selected = null; renderMeetingCards(); };
          conf.appendChild(yes); conf.appendChild(no);
          card.appendChild(conf);
        }
      }
      wrap.appendChild(card);
    }
  }

  function castVote(target) {
    const m = state.meeting;
    if (!m || m.stage !== 'vote' || m.myVote !== undefined) return;
    m.myVote = target;
    m.selected = null;
    snd.vote();
    net({ t: 'vote', target });
    $('#btn-skip-vote').disabled = true;
    $('#meeting-hint').textContent = 'Vote cast. Waiting for others…';
    renderMeetingCards();
  }

  function onVotingStart(m) {
    if (!state.meeting) return;
    state.meeting.stage = 'vote';
    state.meeting.endsAt = Date.now() + m.voteTime * 1000;
    $('#btn-skip-vote').disabled = !state.alive;
    $('#meeting-hint').textContent = state.alive ? 'Click a player to vote, or skip.' : 'The dead watch in silence…';
    addChat({ sys: true, text: '— voting has begun —' });
    renderMeetingCards();
  }

  function onVoted(m) {
    if (!state.meeting) return;
    state.meeting.votedSet.add(m.voterId);
    snd.vote();
    renderMeetingCards();
  }

  $('#btn-skip-vote').onclick = () => castVote('skip');

  function addChat(m) {
    const log = $('#chat-log');
    const div = document.createElement('div');
    div.className = 'chat-msg' + (m.sys ? ' sys' : '');
    if (m.sys) div.textContent = m.text;
    else {
      const b = document.createElement('b');
      b.style.color = colorHex(m.color);
      b.textContent = m.name + ': ';
      div.appendChild(b);
      div.appendChild(document.createTextNode(m.text));
    }
    log.appendChild(div);
    log.scrollTop = log.scrollHeight;
  }

  function sendChat() {
    const inp = $('#chat-input');
    const text = inp.value.trim();
    if (!text) return;
    net({ t: 'chat', text });
    inp.value = '';
  }
  $('#chat-send').onclick = sendChat;
  $('#chat-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') sendChat(); e.stopPropagation(); });

  function onMeetingEnd(m) {
    if (!state.meeting) state.meeting = { stage: 'result', votedSet: new Set() };
    state.meeting.stage = 'result';
    clearInterval(meetingTimerIv);
    $('#meeting-timer').textContent = '';
    $('#btn-skip-vote').disabled = true;

    if (m.ejected) {
      const r = state.roster.get(m.ejected.id);
      if (r) r.alive = false;
      if (m.ejected.id === state.myId) state.alive = false;
    }
    const skips = m.votes.filter((v) => v.target === 'skip' || v.target === 'none').length;
    $('#meeting-hint').textContent = skips ? `${skips} skipped / no vote` : '';
    renderMeetingCards(m);

    // After the reveal pause, play the ejection cutscene (server timing matches).
    clearTimeout(ejectSceneTimer);
    ejectSceneTimer = setTimeout(() => {
      ejectSceneTimer = null;
      $('#overlay-meeting').classList.add('hidden');
      playEjectScene(m);
    }, MEETING_RESULT_MS);
  }

  /* ============================ eject cutscene ============================ */

  let ejectAnim = null;
  let ejectSceneTimer = null;

  function playEjectScene(m) {
    const ov = $('#overlay-eject');
    const cv = $('#eject-canvas');
    ov.classList.remove('hidden');
    cv.width = ov.clientWidth; cv.height = ov.clientHeight;
    const ctx = cv.getContext('2d');
    snd.eject();

    let line1, line2;
    if (m.ejected) {
      line1 = `${m.ejected.name} was ejected.`;
      line2 = m.ejected.wasImpostor ? `${m.ejected.name} was An Impostor.` : `${m.ejected.name} was not An Impostor.`;
    } else {
      line1 = m.tie ? 'No one was ejected. (Tie)' : 'No one was ejected. (Skipped)';
      line2 = '';
    }
    const line3 = `${m.remainingImpostors} Impostor${m.remainingImpostors === 1 ? '' : 's'} remain${m.remainingImpostors === 1 ? 's' : ''}.`;

    const stars = [];
    for (let i = 0; i < 90; i++) stars.push({ x: Math.random() * cv.width, y: Math.random() * cv.height, s: Math.random() * 1.8 + 0.4 });
    const t0 = performance.now();
    const full = line1 + (line2 ? '\n' + line2 : '') + '\n' + line3;

    cancelAnimationFrame(ejectAnim);
    (function frame(now) {
      if (ov.classList.contains('hidden')) return;
      const t = (now - t0) / 1000;
      ctx.fillStyle = '#030510';
      ctx.fillRect(0, 0, cv.width, cv.height);
      ctx.fillStyle = '#cfd8ff';
      for (const st of stars) {
        st.x -= st.s * 1.6;
        if (st.x < 0) st.x = cv.width;
        ctx.globalAlpha = 0.3 + st.s / 3;
        ctx.fillRect(st.x, st.y, st.s, st.s);
      }
      ctx.globalAlpha = 1;
      if (m.ejected) {
        const px = cv.width * (-0.1 + (t / 6) * 1.2);
        const py = cv.height * 0.38 + Math.sin(t * 1.1) * 30;
        ctx.save();
        ctx.translate(px, py);
        ctx.rotate(t * 1.4);
        drawBean(ctx, 0, 0, 2.4, colorHex(m.ejected.color), 1, 0);
        ctx.restore();
      }
      // typewriter
      const chars = Math.floor(t * 26);
      $('#eject-text').textContent = full.slice(0, chars);
      ejectAnim = requestAnimationFrame(frame);
    })(t0);
  }

  /* ============================ resume / end ============================ */

  function onResume(m) {
    state.phase = 'play';
    state.meeting = null;
    state.me.x = m.x; state.me.y = m.y;
    state.killCdEnd = Date.now() + state.settings.killCooldown * 1000;
    state.bodies = [];
    for (const p of m.players) {
      const r = state.roster.get(p.id);
      if (r) { r.alive = p.alive; r.connected = p.connected; }
    }
    clearTimeout(ejectSceneTimer); ejectSceneTimer = null;
    cancelAnimationFrame(ejectAnim);
    $('#overlay-eject').classList.add('hidden');
    $('#overlay-meeting').classList.add('hidden');
    $('#eject-text').textContent = '';
  }

  function onGameOver(m) {
    state.phase = 'end';
    clearTimeout(ejectSceneTimer); ejectSceneTimer = null;
    cancelAnimationFrame(ejectAnim);
    hideAllOverlays();
    closeTask();
    clearInterval(meetingTimerIv);

    const iWon = (m.winner === 'impostor') === (state.role === 'impostor');
    $('#end-title').textContent = iWon ? 'VICTORY' : 'DEFEAT';
    $('#end-title').className = iWon ? 'win' : 'lose';
    $('#end-reason').textContent = m.reason;
    $('#end-impostors').textContent = 'Impostor' + (m.impostors.length > 1 ? 's' : '') + ': ' +
      m.impostors.map((i) => i.name).join(', ');

    const bc = $('#end-beans');
    const ctx = bc.getContext('2d');
    ctx.clearRect(0, 0, bc.width, bc.height);
    const winners = m.winner === 'impostor'
      ? m.impostors
      : m.players.filter((p) => !m.impostors.some((i) => i.id === p.id));
    const step = Math.min(100, bc.width / (winners.length + 1));
    winners.forEach((p, i) => {
      const x = bc.width / 2 + (i - (winners.length - 1) / 2) * step;
      drawBean(ctx, x, 100, 2, colorHex(p.color), i % 2 ? -1 : 1, 0);
      ctx.fillStyle = '#dfe9ff'; ctx.font = '12px "Chakra Petch"'; ctx.textAlign = 'center';
      ctx.fillText(p.name, x, 140);
    });

    refreshEndControls();
    $('#overlay-end').classList.remove('hidden');
    if (iWon) snd.win(); else snd.lose();
  }

  // Only the host gets PLAY AGAIN. Re-run whenever host may have changed
  // (initial game over, or host migration via playerGone).
  function refreshEndControls() {
    const isHost = state.myId === state.hostId;
    $('#btn-again').classList.toggle('hidden', !isHost);
    $('#end-wait').classList.toggle('hidden', isHost);
  }

  $('#btn-again').onclick = () => { snd.click(); net({ t: 'playAgain' }); };
  $('#btn-exit').onclick = () => location.reload();

  function hideAllOverlays() {
    for (const id of ['overlay-intro', 'overlay-task', 'overlay-meeting', 'overlay-eject', 'overlay-end']) {
      $('#' + id).classList.add('hidden');
    }
  }

  /* ============================== minigames ============================== */

  function openTask(task) {
    snd.click();
    state.taskOpen = { taskId: task.id, cleanup: null };
    $('#task-title').textContent = task.name;
    const box = $('#task-content');
    box.innerHTML = '';
    $('#overlay-task').classList.remove('hidden');
    const done = () => completeTask(task);
    MINIGAMES[task.type](box, done);
  }

  function completeTask(task) {
    // A minigame's success timer can fire just after a meeting yanked the modal
    // shut. The server rejects taskDone outside 'play', so marking it done here
    // would strand the task forever (never re-offered, never counted). Bail if
    // the task modal is no longer the active one for this task.
    if (!state.taskOpen || state.taskOpen.taskId !== task.id || state.phase !== 'play') {
      closeTask();
      return;
    }
    snd.task();
    task.done = true;
    renderTaskList();
    net({ t: 'taskDone', taskId: task.id });
    const box = $('#task-content');
    box.innerHTML = '<div class="task-done-flash">✓ COMPLETE</div>';
    setTimeout(closeTask, 750);
  }

  function closeTask() {
    if (state.taskOpen && state.taskOpen.cleanup) state.taskOpen.cleanup();
    state.taskOpen = null;
    $('#overlay-task').classList.add('hidden');
  }
  $('#task-close').onclick = () => { snd.click(); closeTask(); };

  function openLightsFix(kind) {
    state.taskOpen = { taskId: null, cleanup: null };
    $('#task-title').textContent = 'Fix Lights';
    const box = $('#task-content');
    box.innerHTML = '';
    $('#overlay-task').classList.remove('hidden');
    // flip all switches up
    const wrap = document.createElement('div');
    wrap.className = 'shield-hexes';
    wrap.style.gridTemplateColumns = 'repeat(5, 50px)';
    let left = 5;
    for (let i = 0; i < 5; i++) {
      const sw = document.createElement('div');
      sw.className = 'hex';
      sw.style.width = '50px'; sw.style.height = '62px';
      sw.onclick = () => {
        if (sw.classList.contains('ok')) return;
        snd.click();
        sw.classList.add('ok');
        if (--left === 0) {
          net({ t: 'fixLights' });
          snd.task();
          box.innerHTML = '<div class="task-done-flash">✓ LIGHTS ON</div>';
          setTimeout(closeTask, 600);
        }
      };
      wrap.appendChild(sw);
    }
    const note = document.createElement('p');
    note.className = 'task-note'; note.textContent = 'Flip all the breakers';
    box.appendChild(note);
    box.appendChild(wrap);
  }

  const WIRE_COLORS = ['#ff3b46', '#38b6ff', '#ffd23e', '#ff54d8'];

  const MINIGAMES = {
    wires(box, done) {
      const wrap = document.createElement('div');
      wrap.className = 'wires-box';
      const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      wrap.appendChild(svg);
      const leftOrder = [...WIRE_COLORS].sort(() => Math.random() - 0.5);
      const rightOrder = [...WIRE_COLORS].sort(() => Math.random() - 0.5);
      let active = null, linked = 0;
      const mkNode = (color, i, side) => {
        const n = document.createElement('div');
        n.className = 'wire-node ' + side;
        n.style.background = color;
        n.style.top = 14 + i * 58 + 'px';
        n.dataset.color = color;
        wrap.appendChild(n);
        return n;
      };
      const lefts = leftOrder.map((c, i) => mkNode(c, i, 'left'));
      const rights = rightOrder.map((c, i) => mkNode(c, i, 'right'));
      lefts.forEach((n) => n.onclick = () => {
        if (n.classList.contains('linked')) return;
        snd.click();
        lefts.forEach((o) => o.classList.remove('active'));
        n.classList.add('active');
        active = n;
      });
      rights.forEach((n) => n.onclick = () => {
        if (!active || n.classList.contains('linked')) return;
        if (n.dataset.color !== active.dataset.color) { snd.hover(); return; }
        snd.click();
        const y1 = active.offsetTop + 11, y2 = n.offsetTop + 11;
        const line = document.createElementNS('http://www.w3.org/2000/svg', 'line');
        line.setAttribute('x1', 40); line.setAttribute('y1', y1);
        line.setAttribute('x2', wrap.clientWidth - 40); line.setAttribute('y2', y2);
        line.setAttribute('stroke', n.dataset.color); line.setAttribute('stroke-width', 7);
        line.setAttribute('stroke-linecap', 'round');
        svg.appendChild(line);
        active.classList.add('linked'); active.classList.remove('active');
        n.classList.add('linked');
        active = null;
        if (++linked === 4) setTimeout(done, 300);
      });
      box.appendChild(wrap);
    },

    data(box, done) {
      const pct = document.createElement('div'); pct.className = 'data-pct'; pct.textContent = '0%';
      const bar = document.createElement('div'); bar.className = 'data-bar';
      const fill = document.createElement('div'); fill.className = 'data-fill';
      bar.appendChild(fill);
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary'; btn.textContent = 'START';
      box.appendChild(pct); box.appendChild(bar); box.appendChild(btn);
      let iv = null;
      btn.onclick = () => {
        snd.click();
        btn.disabled = true;
        let p = 0;
        iv = setInterval(() => {
          p += 0.8 + Math.random() * 1.8;
          if (p >= 100) { p = 100; clearInterval(iv); setTimeout(done, 250); }
          pct.textContent = Math.floor(p) + '%';
          fill.style.width = p + '%';
        }, 60);
      };
      state.taskOpen.cleanup = () => clearInterval(iv);
    },

    swipe(box, done) {
      const note = document.createElement('p');
      note.className = 'task-note'; note.textContent = 'Drag the card across — not too fast, not too slow';
      const track = document.createElement('div'); track.className = 'swipe-track';
      const card = document.createElement('div'); card.className = 'swipe-card'; card.textContent = '💳';
      const msg = document.createElement('div'); msg.className = 'swipe-msg'; msg.textContent = 'READY';
      track.appendChild(card);
      box.appendChild(note); box.appendChild(track); box.appendChild(msg);
      let dragging = false, startX = 0, startT = 0, cardX = 0;
      const maxX = () => track.clientWidth - card.clientWidth - 12;
      card.addEventListener('pointerdown', (e) => {
        dragging = true; startX = e.clientX - cardX; startT = performance.now();
        card.setPointerCapture(e.pointerId);
      });
      card.addEventListener('pointermove', (e) => {
        if (!dragging) return;
        cardX = Math.max(0, Math.min(maxX(), e.clientX - startX));
        card.style.left = 6 + cardX + 'px';
      });
      card.addEventListener('pointerup', () => {
        if (!dragging) return;
        dragging = false;
        const dur = (performance.now() - startT) / 1000;
        if (cardX >= maxX() - 4) {
          if (dur < 0.3) { msg.textContent = 'TOO FAST — try again'; snd.hover(); }
          else if (dur > 2.4) { msg.textContent = 'TOO SLOW — try again'; snd.hover(); }
          else { msg.textContent = 'ACCEPTED ✓'; setTimeout(done, 300); return; }
        } else {
          msg.textContent = 'BAD READ — try again'; snd.hover();
        }
        cardX = 0; card.style.left = '6px';
      });
    },

    fuel(box, done) {
      const gauge = document.createElement('div'); gauge.className = 'fuel-gauge';
      const fill = document.createElement('div'); fill.className = 'fuel-fill';
      gauge.appendChild(fill);
      const btn = document.createElement('button');
      btn.className = 'btn btn-secondary fuel-hold'; btn.textContent = 'HOLD TO FUEL';
      box.appendChild(gauge); box.appendChild(btn);
      let p = 0, iv = null;
      const start = (e) => {
        e.preventDefault();
        if (iv) return;
        iv = setInterval(() => {
          p += 1.4;
          fill.style.height = Math.min(100, p) + '%';
          if (p >= 100) { stop(); setTimeout(done, 250); }
        }, 40);
      };
      const stop = () => { clearInterval(iv); iv = null; };
      btn.addEventListener('pointerdown', start);
      window.addEventListener('pointerup', stop);
      state.taskOpen.cleanup = () => { stop(); window.removeEventListener('pointerup', stop); };
    },

    asteroids(box, done) {
      const note = document.createElement('p');
      note.className = 'task-note'; note.textContent = 'Destroy 8 asteroids';
      const cv = document.createElement('canvas');
      cv.className = 'asteroid-field';
      cv.width = 400; cv.height = 250;
      box.appendChild(note); box.appendChild(cv);
      const ctx = cv.getContext('2d');
      const rocks = [];
      for (let i = 0; i < 5; i++) spawnRock();
      function spawnRock() {
        rocks.push({
          x: 420 + Math.random() * 100, y: 20 + Math.random() * 210,
          r: 14 + Math.random() * 14, vx: -(30 + Math.random() * 50),
          rot: Math.random() * 7, vr: (Math.random() - 0.5) * 2,
        });
      }
      let destroyed = 0, run = true;
      let last = performance.now();
      cv.onclick = (e) => {
        const rect = cv.getBoundingClientRect();
        const mx = (e.clientX - rect.left) * (cv.width / rect.width);
        const my = (e.clientY - rect.top) * (cv.height / rect.height);
        for (let i = rocks.length - 1; i >= 0; i--) {
          const r = rocks[i];
          if (S.dist(mx, my, r.x, r.y) < r.r + 6) {
            rocks.splice(i, 1);
            spawnRock();
            destroyed++;
            snd.click();
            if (destroyed >= 8) { run = false; setTimeout(done, 250); }
            break;
          }
        }
      };
      (function frame(now) {
        if (!run || !state.taskOpen) return;
        const dt = Math.min(0.05, (now - last) / 1000);
        last = now;
        ctx.fillStyle = '#05070f'; ctx.fillRect(0, 0, 400, 250);
        ctx.fillStyle = '#cfd8ff';
        for (let i = 0; i < 20; i++) ctx.fillRect((i * 73 + now / 40) % 400, (i * 37) % 250, 1.5, 1.5);
        for (const r of rocks) {
          r.x += r.vx * dt; r.rot += r.vr * dt;
          if (r.x < -30) { r.x = 430; r.y = 20 + Math.random() * 210; }
          ctx.save(); ctx.translate(r.x, r.y); ctx.rotate(r.rot);
          ctx.fillStyle = '#8a7f72'; ctx.strokeStyle = '#0d1120'; ctx.lineWidth = 3;
          ctx.beginPath();
          for (let a = 0; a < 7; a++) {
            const ang = (a / 7) * Math.PI * 2;
            const rad = r.r * (0.75 + ((a * 53) % 10) / 22);
            ctx[a ? 'lineTo' : 'moveTo'](Math.cos(ang) * rad, Math.sin(ang) * rad);
          }
          ctx.closePath(); ctx.fill(); ctx.stroke();
          ctx.restore();
        }
        ctx.fillStyle = '#38fedc'; ctx.font = '16px "Chakra Petch"';
        ctx.fillText(destroyed + ' / 8', 12, 24);
        requestAnimationFrame(frame);
      })(last);
    },

    shields(box, done) {
      const note = document.createElement('p');
      note.className = 'task-note'; note.textContent = 'Activate the red shield cells';
      const grid = document.createElement('div'); grid.className = 'shield-hexes';
      box.appendChild(note); box.appendChild(grid);
      let bad = 0;
      const cells = [];
      for (let i = 0; i < 8; i++) cells.push(Math.random() < 0.5);
      if (!cells.some(Boolean)) cells[3] = true;
      bad = cells.filter(Boolean).length;
      cells.forEach((isBad) => {
        const h = document.createElement('div');
        h.className = 'hex' + (isBad ? '' : ' ok');
        h.onclick = () => {
          if (h.classList.contains('ok')) return;
          snd.click();
          h.classList.add('ok');
          if (--bad === 0) setTimeout(done, 300);
        };
        grid.appendChild(h);
      });
    },

    keypad(box, done) {
      const code = String(10000 + Math.floor(Math.random() * 89999));
      const target = document.createElement('div');
      target.className = 'keypad-target'; target.textContent = 'CODE: ' + code;
      const disp = document.createElement('div'); disp.className = 'keypad-display';
      const grid = document.createElement('div'); grid.className = 'keypad-grid';
      box.appendChild(target); box.appendChild(disp); box.appendChild(grid);
      let cur = '';
      for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', 'C', '0', '✓']) {
        const b = document.createElement('button');
        b.textContent = k;
        b.onclick = () => {
          snd.click();
          if (k === 'C') { cur = ''; }
          else if (k === '✓') {
            if (cur === code) { done(); return; }
            cur = ''; disp.style.color = 'var(--red)';
            setTimeout(() => disp.style.color = '', 400);
          }
          else if (cur.length < 5) cur += k;
          disp.textContent = cur;
        };
        grid.appendChild(b);
      }
    },

    manifolds(box, done) {
      const note = document.createElement('p');
      note.className = 'task-note'; note.textContent = 'Press 1 → 10 in order';
      const grid = document.createElement('div'); grid.className = 'manifold-grid';
      box.appendChild(note); box.appendChild(grid);
      const nums = Array.from({ length: 10 }, (_, i) => i + 1).sort(() => Math.random() - 0.5);
      let next = 1;
      for (const n of nums) {
        const b = document.createElement('button');
        b.textContent = n;
        b.onclick = () => {
          if (b.classList.contains('done')) return;
          if (n === next) {
            snd.click();
            b.classList.add('done');
            next++;
            if (next > 10) setTimeout(done, 300);
          } else {
            snd.hover();
            grid.querySelectorAll('button').forEach((x) => { x.classList.remove('done'); x.classList.add('err'); });
            setTimeout(() => grid.querySelectorAll('button').forEach((x) => x.classList.remove('err')), 350);
            next = 1;
          }
        };
        grid.appendChild(b);
      }
    },

    scan(box, done) {
      const ring = document.createElement('div');
      ring.className = 'scan-ring';
      const span = document.createElement('span');
      ring.appendChild(span);
      const note = document.createElement('p');
      note.className = 'task-note'; note.textContent = 'Hold still. Scanning…';
      box.appendChild(ring); box.appendChild(note);
      let s = 5;
      span.textContent = s;
      const iv = setInterval(() => {
        s--;
        span.textContent = s;
        beep(880 + s * 40, 0.06, 'sine', 0.04);
        if (s <= 0) { clearInterval(iv); done(); }
      }, 1000);
      state.taskOpen.cleanup = () => clearInterval(iv);
    },
  };

  /* ============================ map / rendering ============================ */

  const canvas = $('#game-canvas');
  const cx = canvas.getContext('2d');
  let mapLayer = null;

  function buildMapLayer() {
    mapLayer = document.createElement('canvas');
    mapLayer.width = S.WORLD.w; mapLayer.height = S.WORLD.h;
    const m = mapLayer.getContext('2d');

    // hull glow behind everything
    m.fillStyle = '#070b18';
    m.fillRect(0, 0, S.WORLD.w, S.WORLD.h);

    // outer wall (thick dark), inner wall (light), then floors cover interiors
    for (const pass of [
      { lw: 30, color: '#0a0d1a' },
      { lw: 12, color: '#4d5c95' },
    ]) {
      m.lineWidth = pass.lw; m.strokeStyle = pass.color; m.lineJoin = 'round';
      for (const r of S.MAP) m.strokeRect(r.x, r.y, r.w, r.h);
    }
    for (const r of S.MAP) {
      m.fillStyle = r.room ? '#2c3559' : '#232a47';
      m.fillRect(r.x, r.y, r.w, r.h);
    }

    // floor grid clipped to walkable area
    m.save();
    m.beginPath();
    for (const r of S.MAP) m.rect(r.x, r.y, r.w, r.h);
    m.clip();
    m.strokeStyle = 'rgba(255,255,255,0.045)';
    m.lineWidth = 1;
    for (let gx = 0; gx <= S.WORLD.w; gx += 64) {
      m.beginPath(); m.moveTo(gx, 0); m.lineTo(gx, S.WORLD.h); m.stroke();
    }
    for (let gy = 0; gy <= S.WORLD.h; gy += 64) {
      m.beginPath(); m.moveTo(0, gy); m.lineTo(S.WORLD.w, gy); m.stroke();
    }
    // room tint variation
    for (const r of S.MAP) {
      if (!r.room) continue;
      const g = m.createRadialGradient(r.x + r.w / 2, r.y + r.h / 2, 20, r.x + r.w / 2, r.y + r.h / 2, Math.max(r.w, r.h) / 1.2);
      g.addColorStop(0, 'rgba(90,120,220,0.10)');
      g.addColorStop(1, 'rgba(0,0,0,0.16)');
      m.fillStyle = g;
      m.fillRect(r.x, r.y, r.w, r.h);
    }
    m.restore();

    // cafeteria table
    m.fillStyle = '#3a4470'; m.strokeStyle = '#0d1120'; m.lineWidth = 4;
    m.beginPath(); m.arc(S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y, 62, 0, 7); m.fill(); m.stroke();
    m.fillStyle = '#2c3559';
    m.beginPath(); m.arc(S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y, 46, 0, 7); m.fill();
    m.fillStyle = '#c51820'; m.strokeStyle = '#0d1120';
    m.beginPath(); m.arc(S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y, 17, 0, 7); m.fill(); m.stroke();
    m.fillStyle = 'rgba(255,255,255,.35)';
    m.beginPath(); m.ellipse(S.EMERGENCY_BUTTON.x - 5, S.EMERGENCY_BUTTON.y - 6, 6, 3, -0.5, 0, 7); m.fill();

    // vents
    for (const v of S.VENTS) {
      m.fillStyle = '#171d33'; m.strokeStyle = '#0d1120'; m.lineWidth = 3;
      m.beginPath(); m.ellipse(v.x, v.y, 24, 15, 0, 0, 7); m.fill(); m.stroke();
      m.strokeStyle = '#3d4a80'; m.lineWidth = 3;
      for (let i = -1; i <= 1; i++) {
        m.beginPath(); m.moveTo(v.x - 14, v.y + i * 7); m.lineTo(v.x + 14, v.y + i * 7); m.stroke();
      }
    }

    // room labels
    m.textAlign = 'center';
    m.fillStyle = 'rgba(223,233,255,0.5)';
    for (const r of S.MAP) {
      if (!r.room) continue;
      m.font = '700 22px "Chakra Petch", monospace';
      m.fillText(r.name.toUpperCase(), r.x + r.w / 2, r.y + 30);
    }
  }

  function resizeCanvas() {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
  }
  window.addEventListener('resize', resizeCanvas);

  /* ------------------------------ input ------------------------------ */

  window.addEventListener('keydown', (e) => {
    if (e.target.tagName === 'INPUT') return;
    state.keys[e.code] = true;
    if (state.screen !== 'game') return;
    if (e.code === 'KeyE' || e.code === 'Space') { doAction('use'); e.preventDefault(); }
    if (e.code === 'KeyR') doAction('report');
    if (e.code === 'KeyQ') doAction('kill');
    if (e.code === 'KeyF') doAction('vent');
    if (e.code === 'KeyX') doAction('sabotage');
    if (e.code === 'Escape') closeTask();
  });
  window.addEventListener('keyup', (e) => { state.keys[e.code] = false; });
  window.addEventListener('blur', () => { state.keys = {}; });

  function moveInput(dtSec) {
    if (state.phase !== 'play' && state.phase !== 'intro') { state.me.moving = false; return; }
    if (state.taskOpen || (state.meeting && state.phase === 'meeting')) { state.me.moving = false; return; }
    let dx = 0, dy = 0;
    if (state.keys.KeyW || state.keys.ArrowUp) dy -= 1;
    if (state.keys.KeyS || state.keys.ArrowDown) dy += 1;
    if (state.keys.KeyA || state.keys.ArrowLeft) dx -= 1;
    if (state.keys.KeyD || state.keys.ArrowRight) dx += 1;
    const moving = dx !== 0 || dy !== 0;
    state.me.moving = moving;
    if (!moving) return;
    const len = Math.hypot(dx, dy);
    dx /= len; dy /= len;
    if (dx !== 0) state.me.dir = dx < 0 ? -1 : 1;
    const spd = S.PLAYER_SPEED * dtSec;
    const nx = state.me.x + dx * spd;
    const ny = state.me.y + dy * spd;
    if (!state.alive) {
      // ghosts float free (stay roughly in world)
      state.me.x = Math.max(0, Math.min(S.WORLD.w, nx));
      state.me.y = Math.max(0, Math.min(S.WORLD.h, ny));
      return;
    }
    // slide along walls axis by axis
    if (S.canStand(nx, state.me.y)) state.me.x = nx;
    if (S.canStand(state.me.x, ny)) state.me.y = ny;
    state.me.walk = (state.me.walk || 0) + 0.28;
  }

  function sendPos(now) {
    if (state.phase !== 'play' && state.phase !== 'intro') return;
    if (now - state.lastPosSend < 80) return;
    state.lastPosSend = now;
    net({ t: 'pos', x: Math.round(state.me.x), y: Math.round(state.me.y), dir: state.me.dir, moving: state.me.moving });
  }

  /* ------------------------------ main loop ------------------------------ */

  let lastFrame = performance.now();

  function frame(now) {
    requestAnimationFrame(frame);
    const dt = Math.min(0.05, (now - lastFrame) / 1000);
    lastFrame = now;
    if (state.screen !== 'game') return;

    moveInput(dt);
    sendPos(now);
    lerpRemotes(now);

    const targets = actionTargets();
    updateHud(targets);
    render(now, targets);
  }
  requestAnimationFrame(frame);

  function render(now, targets) {
    if (!mapLayer) buildMapLayer();
    const w = canvas.width, h = canvas.height;
    if (w === 0) return;
    cx.setTransform(1, 0, 0, 1, 0, 0);
    cx.fillStyle = '#04070f';
    cx.fillRect(0, 0, w, h);

    const scale = Math.max(w / 1500, h / 1000);
    const camX = state.me.x - w / 2 / scale;
    const camY = state.me.y - h / 2 / scale;
    cx.setTransform(scale, 0, 0, scale, -camX * scale, -camY * scale);

    // space dust outside the ship
    cx.fillStyle = '#cfd8ff';
    for (let i = 0; i < 60; i++) {
      const sx = ((i * 337 + now / 60) % (S.WORLD.w + 400)) - 200;
      const sy = (i * 211) % (S.WORLD.h + 300) - 150;
      cx.globalAlpha = 0.25;
      cx.fillRect(sx, sy, 2, 2);
    }
    cx.globalAlpha = 1;

    cx.drawImage(mapLayer, 0, 0);

    // task station consoles
    for (const st of S.STATIONS) {
      const mine = state.myTasks.find((t) => t.stationId === st.id && !t.done);
      drawConsole(st.x, st.y, mine ? '#ffd23e' : '#3d4a80', mine, now);
    }
    // lights panel
    if (state.lightsOut) drawConsole(S.LIGHTS_PANEL.x, S.LIGHTS_PANEL.y, '#ff3b46', true, now);

    // emergency button pulse
    if (targets.meeting) {
      cx.strokeStyle = `rgba(255,210,62,${0.5 + Math.sin(now / 200) * 0.3})`;
      cx.lineWidth = 5;
      cx.beginPath(); cx.arc(S.EMERGENCY_BUTTON.x, S.EMERGENCY_BUTTON.y, 74, 0, 7); cx.stroke();
    }

    // bodies
    for (const b of state.bodies) drawCorpse(cx, b.x, b.y, colorHex(b.color));

    // players (sorted by y for depth)
    const draws = [];
    for (const [id, r] of state.remote) {
      if (id === state.myId) continue;
      const ro = state.roster.get(id);
      draws.push({ y: r.y, fn: () => drawPlayer(r.x, r.y, ro, r.dir, r.moving ? r.walk : 0, false) });
    }
    if (!state.alive) {
      for (const [id, g] of state.ghosts) {
        if (id === state.myId) continue;
        const ro = state.roster.get(id);
        draws.push({ y: g.y, fn: () => drawPlayer(g.x, g.y, ro, g.dir, 0, true) });
      }
    }
    const meRo = state.roster.get(state.myId);
    draws.push({
      y: state.me.y,
      fn: () => drawPlayer(state.me.x, state.me.y, meRo, state.me.dir, state.me.moving ? state.me.walk : 0, !state.alive, true),
    });
    draws.sort((a, b) => a.y - b.y);
    for (const d of draws) d.fn();

    // kill target reticle
    if (targets.kill && Date.now() >= state.killCdEnd) {
      const r = state.remote.get(targets.kill);
      if (r) {
        cx.strokeStyle = `rgba(255,59,70,${0.6 + Math.sin(now / 120) * 0.3})`;
        cx.lineWidth = 4;
        cx.beginPath(); cx.arc(r.x, r.y, 42, 0, 7); cx.stroke();
      }
    }

    // fog of war
    cx.setTransform(1, 0, 0, 1, 0, 0);
    if (state.alive && state.phase === 'play') {
      let vision = state.role === 'impostor' ? S.VISION_IMPOSTOR : (state.lightsOut ? S.VISION_LIGHTS_OUT : S.VISION_CREW);
      if (state.lightsOut && state.role === 'crew') vision *= 0.95 + Math.sin(now / 90) * 0.05;
      const px = w / 2, py = h / 2;
      const rad = vision * scale;
      const grad = cx.createRadialGradient(px, py, rad * 0.45, px, py, rad);
      grad.addColorStop(0, 'rgba(3,5,12,0)');
      grad.addColorStop(0.8, 'rgba(3,5,12,0.75)');
      grad.addColorStop(1, 'rgba(3,5,12,0.96)');
      cx.fillStyle = grad;
      cx.fillRect(0, 0, w, h);
    }

    // kill flash
    if (state.flashT > 0) {
      state.flashT -= 0.02;
      cx.fillStyle = `rgba(200,10,20,${state.flashT * 0.4})`;
      cx.fillRect(0, 0, w, h);
    }
  }

  function drawPlayer(x, y, ro, dir, walk, ghost, isMe) {
    if (!ro) return;
    drawBean(cx, x, y, 1.6, colorHex(ro.color), dir, walk, { ghost });
    cx.font = '700 15px "Chakra Petch", monospace';
    cx.textAlign = 'center';
    cx.lineWidth = 4;
    cx.strokeStyle = 'rgba(6,10,22,0.9)';
    const label = ro.name;
    const ly = y - 52;
    cx.strokeText(label, x, ly);
    cx.fillStyle = ghost ? '#9fb0d8' : (isMe ? '#38fedc' : '#e8eeff');
    if (state.role === 'impostor' && state.impostorIds.has(ro.id) ) cx.fillStyle = '#ff3b46';
    cx.fillText(label, x, ly);
  }

  function drawConsole(x, y, color, active, now) {
    cx.save();
    cx.translate(x, y);
    cx.fillStyle = '#1a2140';
    cx.strokeStyle = '#0d1120';
    cx.lineWidth = 3;
    roundRectPath(cx, -20, -16, 40, 30, 6);
    cx.fill(); cx.stroke();
    cx.fillStyle = color;
    if (active) cx.globalAlpha = 0.6 + Math.sin(now / 220) * 0.4;
    roundRectPath(cx, -14, -11, 28, 14, 3);
    cx.fill();
    cx.globalAlpha = 1;
    cx.fillStyle = '#0d1120';
    cx.fillRect(-6, 14, 12, 5);
    cx.restore();
    if (active) {
      cx.strokeStyle = color;
      cx.globalAlpha = 0.35 + Math.sin(now / 220) * 0.25;
      cx.lineWidth = 3;
      cx.beginPath(); cx.arc(x, y, 34, 0, 7); cx.stroke();
      cx.globalAlpha = 1;
    }
  }

  /* ================================ boot ================================ */

  window.__game = state; // debug/testing handle
  window.__net = net;
  window.__msg = handleMsg;
  buildColorPicker();
  paradeLoop();
  const params = new URLSearchParams(location.search);
  if (params.get('code')) $('#code-input').value = params.get('code').toUpperCase().slice(0, 4);
  document.fonts && document.fonts.ready.then(() => { mapLayer = null; });
})();
