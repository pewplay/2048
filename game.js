// 2048 — PewPlay
// Slide the tiles, merge equal numbers, build the 2048 tile.
// Zero-bar HUD: mode panel top-left, big scoreboard top-centre, red
// fullscreen + pause/sound top-right (also in the menu). Swipe anywhere.
// Plain script (no modules): works by opening index.html directly.
(function () {
  'use strict';

  const GAME_ID = '2048';
  const N = 4;
  const SLIDE_MS = 110;

  const store = {
    get(k, d) { try { const v = localStorage.getItem(GAME_ID + ':' + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } },
    set(k, v) { try { localStorage.setItem(GAME_ID + ':' + k, JSON.stringify(v)); } catch (e) { /* storage blocked */ } },
  };

  const $ = id => document.getElementById(id);
  const app = $('app');
  const board = $('board');
  const cellsEl = $('cells');
  const tilesEl = $('tiles');
  const scoreEl = $('score');
  const bestEl = $('best');
  const timeEl = $('time');
  const btnNew = $('btn-new');
  const btnUndo = $('btn-undo');
  const btnSound = $('btn-sound');
  const btnPause = $('btn-pause');
  const btnFs = $('btn-fullscreen');
  const hudModeSub = $('hud-mode-sub');
  const startEl = $('start');
  const recordEl = $('record');
  const ovThird = $('ov-third');
  const srStatus = $('sr-status');
  const overlay = $('overlay');
  const ovTitle = $('ov-title');
  const ovText = $('ov-text');
  const ovPrimary = $('ov-primary');
  const ovSecondary = $('ov-secondary');

  // ── state ─────────────────────────────────────────
  let grid = [];           // grid[r][c] = tile | null
  let score = 0;
  let best = store.get('best', 0);
  let bestTime = store.get('bestTime', 0);
  let won = false;         // 2048 reached (keep playing afterwards)
  let over = false;
  let paused = false;
  let inMenu = true;       // start screen is showing
  let elapsed = 0;         // ms of play
  let clockStart = 0;      // performance.now() when the clock last started, 0 = stopped
  let undoSnap = null;
  let nextId = 1;
  let pending = null;      // { timer, finish } while tiles slide
  let soundOn = store.get('sound', true);
  let geo = { size: 400, gap: 12, cell: 85 };
  let overlayActions = {};

  // ── sound (generated, starts only after a user gesture) ──
  let actx = null;
  function audio() {
    if (!soundOn) return null;
    if (!actx) {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (!AC) return null;
      try { actx = new AC(); } catch (e) { return null; }
    }
    if (actx.state === 'suspended') actx.resume();
    return actx;
  }
  function tone(freq, dur, type, vol, delay) {
    const a = audio();
    if (!a) return;
    const t = a.currentTime + (delay || 0);
    const o = a.createOscillator();
    const g = a.createGain();
    o.type = type || 'sine';
    o.frequency.setValueAtTime(freq, t);
    o.frequency.exponentialRampToValueAtTime(freq * 1.25, t + dur);
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol || 0.12, t + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination);
    o.start(t);
    o.stop(t + dur + 0.02);
  }
  const sfx = {
    slide() { tone(180, 0.06, 'triangle', 0.04); },
    merge(v) { tone(220 * Math.pow(2, Math.log2(v) / 4), 0.14, 'sine', 0.13); },
    win() { [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.22, 'triangle', 0.12, i * 0.09)); },
    over() { [392, 330, 262].forEach((f, i) => tone(f, 0.25, 'sine', 0.1, i * 0.12)); },
  };

  // ── layout ────────────────────────────────────────
  function layout() {
    // riserve per HUD/azioni: devono combaciare con i padding di .stage in style.css
    const W = window.innerWidth, H = window.innerHeight;
    const probe = document.createElement('div');
    probe.style.cssText = 'position:fixed;visibility:hidden;padding:env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left)';
    document.body.appendChild(probe);
    const cs = getComputedStyle(probe);
    const sT = parseFloat(cs.paddingTop) || 0, sR = parseFloat(cs.paddingRight) || 0;
    const sB = parseFloat(cs.paddingBottom) || 0, sL = parseFloat(cs.paddingLeft) || 0;
    probe.remove();
    let size;
    if (W <= 640) size = Math.min(W - 32 - sL - sR, H - 246 - sT - sB);   // verticale: scoreboard sopra, azioni sotto
    else if (H <= 560) size = Math.min(W - 232 - sL - sR, H - 100 - sT - sB); // telefono orizzontale: rotaia sinistra
    else if (W <= 1100) size = Math.min(W - 268 - sL - sR, H - 142 - sT - sB); // desktop stretto: niente pannello how
    else size = Math.min(W - 488 - sL - sR, H - 142 - sT - sB);           // desktop: due rotaie laterali
    size = Math.max(200, Math.floor(Math.min(size, 620)));
    const gap = Math.max(6, Math.round(size * 0.028));
    const cell = (size - gap * (N + 1)) / N;
    geo = { size, gap, cell };
    app.style.setProperty('--board', size + 'px');
    app.style.setProperty('--radius', Math.round(cell * 0.14) + 'px');

    cellsEl.innerHTML = '';
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const d = document.createElement('div');
      d.className = 'cell';
      d.style.width = d.style.height = cell + 'px';
      d.style.left = (gap + c * (cell + gap)) + 'px';
      d.style.top = (gap + r * (cell + gap)) + 'px';
      cellsEl.appendChild(d);
    }
    forEachTile(t => paint(t, true));
  }

  // ── tiles ─────────────────────────────────────────
  function forEachTile(fn) {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (grid[r][c]) fn(grid[r][c]);
  }
  function makeTile(v, r, c, cls) {
    const el = document.createElement('div');
    const face = document.createElement('div');
    face.className = 'face';
    el.appendChild(face);
    const t = { id: nextId++, v, r, c, el, face };
    tilesEl.appendChild(el);
    paint(t, true);
    if (cls) el.classList.add(cls);
    return t;
  }
  function paint(t, instant) {
    const { gap, cell } = geo;
    const el = t.el;
    if (instant) el.style.transition = 'none';
    el.style.width = el.style.height = cell + 'px';
    el.style.transform = 'translate(' + (gap + t.c * (cell + gap)) + 'px,' + (gap + t.r * (cell + gap)) + 'px)';
    if (instant) { void el.offsetWidth; el.style.transition = ''; }
    setValue(t, t.v);
  }
  function setValue(t, v) {
    t.v = v;
    const digits = String(v).length;
    const k = digits <= 2 ? 0.48 : digits === 3 ? 0.4 : digits === 4 ? 0.32 : 0.26;
    t.face.style.fontSize = Math.round(geo.cell * k) + 'px';
    t.face.textContent = v;
    t.el.className = 'tile ' + (v > 2048 ? 'vbig' : 'v' + v);
  }

  function emptyCells() {
    const out = [];
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) if (!grid[r][c]) out.push([r, c]);
    return out;
  }
  function spawn() {
    const free = emptyCells();
    if (!free.length) return;
    const [r, c] = free[Math.floor(Math.random() * free.length)];
    grid[r][c] = makeTile(Math.random() < 0.9 ? 2 : 4, r, c, 'new');
  }

  function largest() { let m = 0; forEachTile(t => { m = Math.max(m, t.v); }); return m; }
  function announce(msg) { srStatus.textContent = ''; requestAnimationFrame(() => { srStatus.textContent = msg; }); }

  // ── game flow ────────────────────────────────────
  function newGame(quiet) {
    finishPending();
    tilesEl.innerHTML = '';
    grid = Array.from({ length: N }, () => Array(N).fill(null));
    score = 0; won = false; over = false; paused = false;
    elapsed = 0; clockStart = 0; undoSnap = null;
    spawn(); spawn();
    inMenu = false;
    startEl.classList.add('hidden');
    hideOverlay();
    updateHud();
    if (!quiet) announce('New game. Two tiles on the board. Slide with the arrow keys, W A S D, or a swipe.');
  }

  function openMenu() {
    finishPending();
    stopClock();
    paused = false;
    inMenu = true;
    hideOverlay();
    startEl.classList.remove('hidden');
    startEl.scrollTop = 0;
    const parts = [];
    if (best) parts.push('Best score ' + best);
    if (bestTime) parts.push('fastest 2048 in ' + fmt(bestTime));
    recordEl.textContent = parts.join(' · ');
    announce('Main menu.' + (parts.length ? ' ' + parts.join(', ') + '.' : ''));
  }

  function snapshot() {
    return { cells: grid.map(row => row.map(t => (t ? t.v : 0))), score, won };
  }
  function restore(s) {
    finishPending();
    tilesEl.innerHTML = '';
    grid = s.cells.map((row, r) => row.map((v, c) => (v ? makeTile(v, r, c) : null)));
    score = s.score; won = s.won; over = false;
    hideOverlay();
    updateHud();
  }
  function undo() {
    if (!undoSnap || paused || inMenu) return;
    const s = undoSnap;
    undoSnap = null;
    restore(s);
    startClock();
    announce('Move undone. Score ' + score + ', largest tile ' + largest() + '.');
  }

  // lines of cells, listed from the edge the tiles slide towards
  function linesFor(dir) {
    const lines = [];
    for (let i = 0; i < N; i++) {
      const line = [];
      for (let j = 0; j < N; j++) {
        if (dir === 'left') line.push([i, j]);
        else if (dir === 'right') line.push([i, N - 1 - j]);
        else if (dir === 'up') line.push([j, i]);
        else line.push([N - 1 - j, i]);
      }
      lines.push(line);
    }
    return lines;
  }

  function move(dir) {
    if (over || paused || inMenu || !overlay.classList.contains('hidden')) return;
    finishPending();  // may open the win/game-over panel: then this move must not run
    if (over || paused || inMenu || !overlay.classList.contains('hidden')) return;
    const before = snapshot();
    const next = Array.from({ length: N }, () => Array(N).fill(null));
    const absorbed = [];
    const mergedTiles = [];
    let changed = false;
    let gained = 0;

    for (const line of linesFor(dir)) {
      const tiles = line.map(([r, c]) => grid[r][c]).filter(Boolean);
      const out = [];
      for (const t of tiles) {
        const last = out[out.length - 1];
        if (last && !last.merged && last.v === t.v) {
          last.merged = true;
          last.v *= 2;
          last.eaten = t;
        } else {
          out.push({ tile: t, v: t.v, merged: false, eaten: null });
        }
      }
      out.forEach((o, i) => {
        const [r, c] = line[i];
        if (o.tile.r !== r || o.tile.c !== c) changed = true;
        o.tile.r = r; o.tile.c = c;
        next[r][c] = o.tile;
        if (o.eaten) {
          changed = true;
          o.eaten.r = r; o.eaten.c = c;
          absorbed.push(o.eaten);
          mergedTiles.push([o.tile, o.v]);
          gained += o.v;
        }
      });
    }
    if (!changed) { announce('No tiles can slide ' + dir + '.'); return; }

    undoSnap = before;
    grid = next;
    startClock();
    forEachTile(t => { t.el.classList.remove('new', 'merged'); movePaint(t); });
    absorbed.forEach(t => { t.el.style.zIndex = 0; movePaint(t); });

    const finish = () => {
      pending = null;
      absorbed.forEach(t => t.el.remove());
      let top = 0;
      mergedTiles.forEach(([t, v]) => {
        setValue(t, v);
        t.el.classList.add('merged');
        t.el.style.zIndex = 2;
        top = Math.max(top, v);
      });
      if (top) sfx.merge(top); else sfx.slide();
      score += gained;
      if (gained) bump(scoreEl);
      spawn();
      updateHud();
      if (!won && mergedTiles.some(([, v]) => v === 2048)) return winGame();
      if (!canMove()) return loseGame();
      announce(mergedTiles.length
        ? 'Merged ' + mergedTiles.map(([, v]) => v).join(' and ') + '. Score ' + score + ', largest tile ' + largest() + '.'
        : 'Slid ' + dir + '. Score ' + score + ', largest tile ' + largest() + '.');
    };
    const reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    pending = { timer: setTimeout(finish, reduced ? 0 : SLIDE_MS), finish };
  }
  function movePaint(t) {
    const { gap, cell } = geo;
    t.el.style.transform = 'translate(' + (gap + t.c * (cell + gap)) + 'px,' + (gap + t.r * (cell + gap)) + 'px)';
  }
  function finishPending() {
    if (!pending) return;
    clearTimeout(pending.timer);
    pending.finish();
  }

  function canMove() {
    for (let r = 0; r < N; r++) for (let c = 0; c < N; c++) {
      const t = grid[r][c];
      if (!t) return true;
      if (c + 1 < N && grid[r][c + 1] && grid[r][c + 1].v === t.v) return true;
      if (r + 1 < N && grid[r + 1][c] && grid[r + 1][c].v === t.v) return true;
    }
    return false;
  }

  function winGame() {
    won = true;
    stopClock();
    const t = elapsed;
    let extra = '';
    if (!bestTime || t < bestTime) { bestTime = t; store.set('bestTime', t); extra = ' New fastest time!'; }
    else extra = ' Fastest: ' + fmt(bestTime) + '.';
    sfx.win();
    announce('You win. You built the 2048 tile in ' + fmt(t) + '. Score ' + score + '.');
    showOverlay('You win', 'You built 2048 in ' + fmt(t) + '.' + extra,
      'Keep going', () => { hideOverlay(); startClock(); },
      'New game', newGame, 'Main menu', openMenu);
  }
  function loseGame() {
    over = true;
    stopClock();
    sfx.over();
    announce('No moves left. Final score ' + score + ', largest tile ' + largest() + '.');
    const text = 'Score ' + score + (score >= best && score > 0 ? ' — a new best!' : ' · Best ' + best);
    if (undoSnap) showOverlay('No moves left', text, 'Try again', newGame, 'Undo', () => { over = false; undo(); }, 'Main menu', openMenu);
    else showOverlay('No moves left', text, 'Try again', newGame, 'Main menu', openMenu);
  }

  // ── clock ────────────────────────────────────────
  function startClock() { if (!clockStart && !paused && !over) clockStart = performance.now(); }
  function stopClock() { if (clockStart) { elapsed += performance.now() - clockStart; clockStart = 0; } }
  function now() { return elapsed + (clockStart ? performance.now() - clockStart : 0); }
  function fmt(ms) {
    const s = Math.floor(ms / 1000);
    const h = Math.floor(s / 3600);
    const m = Math.floor((s % 3600) / 60);
    const ss = String(s % 60).padStart(2, '0');
    return h ? h + ':' + String(m).padStart(2, '0') + ':' + ss : m + ':' + ss;
  }
  setInterval(() => { timeEl.textContent = fmt(now()); }, 250);

  function pause() {
    if (paused || over || inMenu || !overlay.classList.contains('hidden')) return;
    finishPending();
    paused = true;
    stopClock();
    announce('Paused. Score ' + score + ', time ' + fmt(now()) + '.');
    showOverlay('Paused', 'Score ' + score + ' · Time ' + fmt(now()) + '\nYour board is waiting.', 'Resume', resume, 'New game', newGame, 'Main menu', openMenu);
  }
  function resume() {
    if (!paused) return;
    paused = false;
    hideOverlay();
    if (elapsed > 0) startClock();
    announce('Resumed. Score ' + score + ', largest tile ' + largest() + '.');
  }

  // ── HUD & overlay ────────────────────────────────
  function updateHud() {
    scoreEl.textContent = score;
    if (score > best) { best = score; store.set('best', best); }
    bestEl.textContent = best;
    timeEl.textContent = fmt(now());
    btnUndo.disabled = !undoSnap;
    const big = largest();
    hudModeSub.textContent = big ? 'Largest tile ' + big + ' · reach 2048' : 'Merge equal tiles · reach 2048';
  }
  function bump(el) {
    el.classList.remove('bump');
    void el.offsetWidth;
    el.classList.add('bump');
  }
  function showOverlay(title, text, primary, onPrimary, secondary, onSecondary, third, onThird) {
    ovTitle.textContent = title;
    ovText.textContent = text;
    ovPrimary.textContent = primary;
    ovSecondary.textContent = secondary || '';
    ovSecondary.classList.toggle('hidden', !secondary);
    ovThird.textContent = third || '';
    ovThird.classList.toggle('hidden', !third);
    overlayActions = { primary: onPrimary, secondary: onSecondary, third: onThird };
    overlay.classList.remove('hidden');
    ovPrimary.focus();
  }
  function hideOverlay() { overlay.classList.add('hidden'); }

  function setSound(on) {
    soundOn = on;
    store.set('sound', on);
    btnSound.setAttribute('aria-pressed', String(on));
    btnSound.setAttribute('aria-label', on ? 'Sound on' : 'Sound off');
    if (srStatus) announce(on ? 'Sound on.' : 'Sound off.');
  }

  // ── input ────────────────────────────────────────
  const KEYS = {
    ArrowLeft: 'left', ArrowRight: 'right', ArrowUp: 'up', ArrowDown: 'down',
    a: 'left', d: 'right', w: 'up', s: 'down', A: 'left', D: 'right', W: 'up', S: 'down',
  };
  document.addEventListener('keydown', e => {
    const onButton = e.target && e.target.tagName === 'BUTTON';
    if ((e.key === 'm' || e.key === 'M') && !e.ctrlKey && !e.metaKey && !e.altKey) { setSound(!soundOn); return; }
    if (inMenu) {
      if (e.key in KEYS && e.key.startsWith('Arrow')) e.preventDefault();
      if ((e.key === 'Enter' || e.key === ' ') && !onButton) { e.preventDefault(); audio(); newGame(); }
      return;
    }
    if ((e.key === 'Escape' || e.key === 'p' || e.key === 'P') && !e.repeat && !e.ctrlKey && !e.metaKey) {
      if (e.key === 'Escape' && fsElement()) return; // Esc esce dal fullscreen, niente pausa
      e.preventDefault();
      if (paused) resume(); else pause();
      return;
    }
    if (e.ctrlKey && (e.key === 'z' || e.key === 'Z')) { e.preventDefault(); undo(); return; }
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    if (!overlay.classList.contains('hidden')) {
      if ((e.key === 'Enter' || e.key === ' ') && !onButton) { e.preventDefault(); overlayActions.primary && overlayActions.primary(); }
      else if (e.key in KEYS) e.preventDefault();
      return;
    }
    if (onButton) e.target.blur();
    if (e.key in KEYS) { e.preventDefault(); move(KEYS[e.key]); return; }
    if (e.key === ' ') { e.preventDefault(); return; }
    if (e.key === 'r' || e.key === 'R') newGame();
    else if (e.key === 'u' || e.key === 'U') undo();
  });

  // swipe / drag anywhere on the page
  let drag = null;
  document.addEventListener('pointerdown', e => {
    if (inMenu || e.target.closest('button, .pp-overlay, .pp-start')) return;
    drag = { x: e.clientX, y: e.clientY, id: e.pointerId, done: false };
  });
  document.addEventListener('pointermove', e => {
    if (!drag || drag.done || e.pointerId !== drag.id) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    const dist = Math.max(Math.abs(dx), Math.abs(dy));
    const need = e.pointerType === 'mouse' ? 36 : 26;
    if (dist < need) return;
    drag.done = true;
    if (Math.abs(dx) > Math.abs(dy)) move(dx > 0 ? 'right' : 'left');
    else move(dy > 0 ? 'down' : 'up');
  });
  const endDrag = () => { drag = null; };
  document.addEventListener('pointerup', endDrag);
  document.addEventListener('pointercancel', endDrag);

  function onButton(btn, fn) {
    btn.addEventListener('click', () => { audio(); fn(); btn.blur(); });
  }
  onButton(btnNew, newGame);
  onButton(btnPause, () => { if (paused) resume(); else pause(); });
  onButton($('btn-play'), newGame);
  onButton(ovThird, () => overlayActions.third && overlayActions.third());
  onButton(btnUndo, undo);
  onButton(btnSound, () => setSound(!soundOn));
  onButton(ovPrimary, () => overlayActions.primary && overlayActions.primary());
  onButton(ovSecondary, () => overlayActions.secondary && overlayActions.secondary());

  // ── fullscreen: pulsante rosso dentro il gioco, anche in menu ──
  // Safari iPhone non ha il fullscreen degli elementi: pulsante nascosto.
  // Se la richiesta viene rifiutata (iframe senza allowfullscreen) si nasconde.
  function fsElement() { return document.fullscreenElement || document.webkitFullscreenElement || null; }
  function fsSupported() {
    const el = document.documentElement;
    return !!((document.fullscreenEnabled || document.webkitFullscreenEnabled) &&
              (el.requestFullscreen || el.webkitRequestFullscreen));
  }
  function syncFs() { btnFs.setAttribute('aria-label', fsElement() ? 'Exit fullscreen' : 'Enter fullscreen'); }
  if (!fsSupported()) btnFs.classList.add('hidden');
  document.addEventListener('fullscreenchange', syncFs);
  document.addEventListener('webkitfullscreenchange', syncFs);
  onButton(btnFs, () => {
    try {
      let pr;
      if (fsElement()) pr = document.exitFullscreen ? document.exitFullscreen() : document.webkitExitFullscreen();
      else {
        const el = document.documentElement;
        pr = el.requestFullscreen ? el.requestFullscreen() : el.webkitRequestFullscreen();
      }
      if (pr && pr.catch) pr.catch(() => btnFs.classList.add('hidden'));
    } catch (err) { btnFs.classList.add('hidden'); }
  });

  document.addEventListener('visibilitychange', () => { if (document.hidden) pause(); });
  window.addEventListener('blur', pause);
  window.addEventListener('resize', layout);

  // deterministic boards for screenshots and headless tests; never writes best/bestTime
  const ARRANGE = {
    1: { score: 1240, time: 96000, cells: [[2,4,8,2],[4,16,32,4],[2,8,64,16],[0,4,128,256]] },
    2: { score: 9860, time: 214000, cells: [[2,4,8,16],[32,64,128,256],[512,256,128,64],[0,8,4,1024]] },
    3: { score: 17420, time: 301000, cells: [[1024,1024,4,2],[512,256,128,64],[32,16,8,4],[2,0,4,8]] },
  };
  window.__2048 = {
    arrange(n) {
      const a = ARRANGE[n]; if (!a) return false;
      finishPending(); tilesEl.innerHTML = '';
      grid = a.cells.map((row, r) => row.map((v, c) => (v ? makeTile(v, r, c) : null)));
      score = a.score; elapsed = a.time; clockStart = 0;
      won = a.cells.flat().some(v => v >= 2048); over = false; paused = false; inMenu = false; undoSnap = null;
      startEl.classList.add('hidden'); hideOverlay();
      scoreEl.textContent = score; bestEl.textContent = Math.max(best, score);
      timeEl.textContent = fmt(elapsed); btnUndo.disabled = true;
      hudModeSub.textContent = 'Largest tile ' + largest() + ' · reach 2048';
      return true;
    },
    state() {
      return { cells: grid.map(row => row.map(t => (t ? t.v : 0))), score, best, bestTime,
        won, over, paused, inMenu, elapsed: Math.round(now()), soundOn, undo: !!undoSnap };
    },
  };

  // ── start ────────────────────────────────────────
  setSound(soundOn);
  grid = Array.from({ length: N }, () => Array(N).fill(null));
  layout();
  newGame(true);
  layout();
  openMenu();
})();
