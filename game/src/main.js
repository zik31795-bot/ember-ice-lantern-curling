// Ember & Ice — Lantern Curling.
// A complete top-down curling match on a lantern-lit alpine sheet at night:
// you skip Team Ember (crimson, flame handles) against the AI's Team Frost
// (teal, snowflake handles). Aim with the mouse, pick a curl with A/D, hold to
// charge the throw, release, then sweep the stone home. Six stones a side,
// four ends, hammer to the team that did not score. Pure canvas + WebAudio,
// zero network requests.
//
// Systems, in file order: sheet geometry & match state, stone physics
// (friction, curl, elastic collisions), shot simulation shared by the aim
// preview and the AI's candidate search, turn/end flow, input, the painted
// night-sheet backdrop, stone/HUD rendering, screenshot staging (?shot=…),
// and a headless self-test (?test=1).
import * as Snd from './audio.js';

const W = 1280, H = 720;
const canvas = document.getElementById('game');
const ctx = canvas.getContext('2d');
canvas.width = W; canvas.height = H;
const statusEl = document.getElementById('status');
const params = new URLSearchParams(location.search);
const SHOT = params.get('shot');
const TEST = params.has('test');

// ---------- sheet geometry (logical pixels, house on the right) ----------
const SHEET = { x0: 64, x1: 1216, y0: 100, y1: 656 };
const CY = (SHEET.y0 + SHEET.y1) / 2;            // centre line y = 378
const HOUSE_X = 1004;                            // tee / button x
const RINGS = [168, 112, 56, 20];                // 12ft, 8ft, 4ft, button
const HOG_FAR = 838, HOG_NEAR = 302, BACK_X = 1174;
const HACK_X = 186;
const STONE_R = 18;
const FRICTION = 92;                             // px/s^2 on clean ice
const CURL_K = 11.5;                             // lateral accel scale
const STONES_PER_END = 6;
const ENDS = 4;

const TEAMS = [
  { id: 0, name: 'EMBER', short: 'EMB', color: '#e33e4e', dark: '#8f1d2c', light: '#ff8a7a', icon: 'flame' },
  { id: 1, name: 'FROST', short: 'FRO', color: '#17b6c9', dark: '#0a6d80', light: '#8fe8f2', icon: 'snow' },
];
const DIFFS = [
  { name: 'Club Night', angleNoise: 0.011, speedNoise: 26, sweep: 0.25 },
  { name: 'League', angleNoise: 0.0055, speedNoise: 14, sweep: 0.6 },
  { name: 'Championship', angleNoise: 0.0022, speedNoise: 6, sweep: 0.95 },
];

// Deterministic RNG so staged screenshots and the ice texture are stable.
let rngState = (parseInt(params.get('seed') || '7', 10) >>> 0) || 7;
function rnd() {
  rngState ^= rngState << 13; rngState ^= rngState >>> 17; rngState ^= rngState << 5;
  return ((rngState >>> 0) % 100000) / 100000;
}
const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
const BUTTON = { x: HOUSE_X, y: CY };

// ---------- match state ----------
const G = {
  screen: 'title',          // title | play | endScore | matchEnd
  phase: 'aim',             // aim | charge | slide | aiThink | settle
  difficulty: 1,
  stones: [],               // {x,y,vx,vy,spin,team,moving,hit,dead,rot}
  thrown: [0, 0],
  score: [0, 0],
  endScores: [],            // per-end [ember, frost]
  end: 1,
  hammer: 0,                // team throwing last this end
  turn: 1,                  // team to throw (non-hammer opens)
  aimAngle: 0, curl: 1, power: 0, chargeDir: 1,
  active: null,             // stone currently sliding
  sweeping: false,
  banner: '', bannerSub: '', bannerT: 0, bannerAge: 0,
  history: [],
  particles: [], trails: [],
  paused: false, time: 0, aiTimer: 0, aiPlan: null,
  mouse: { x: HOUSE_X, y: CY, down: false, speed: 0, lastX: 0, lastY: 0 },
  keys: {},
  lastEndResult: null,
  counting: [],             // stone refs highlighted on the score screen
  frozen: false,            // screenshot staging: render one composed frame
};

function newStone(team, x, y) {
  return { x, y, vx: 0, vy: 0, spin: 0, team, moving: false, hit: false, dead: false, rot: rnd() * 6.28, id: Math.random() };
}
function liveStones(list) { return (list || G.stones).filter(s => !s.dead); }
function stonesLeft(team) { return STONES_PER_END - G.thrown[team]; }
function say(msg) { if (statusEl) statusEl.textContent = msg; }
function banner(main, sub) { G.banner = main; G.bannerSub = sub || ''; G.bannerT = 3.4; G.bannerAge = 0; say(main); }

// ---------- physics ----------
// One integration step over a stone list. Curl is a lateral acceleration
// perpendicular to travel, growing as the stone slows (the classic late
// bend); sweeping cuts friction and straightens the line. Collisions are
// elastic between equal masses with a little spin handed across.
function stepPhysics(stones, dt, sweepStone) {
  let maxSpeed = 0;
  for (const s of stones) {
    if (s.dead || !s.moving) continue;
    const sp = Math.hypot(s.vx, s.vy);
    if (sp <= 0) { s.moving = false; continue; }
    const swept = sweepStone === s;
    const fric = FRICTION * (swept ? 0.52 : 1);
    const ux = s.vx / sp, uy = s.vy / sp;
    const curlA = s.spin * CURL_K * clamp(1.18 - sp / 950, 0.15, 1) * (swept ? 0.55 : 1);
    s.vx += (-uy * curlA - ux * fric) * dt;
    s.vy += (ux * curlA - uy * fric) * dt;
    const nsp = Math.hypot(s.vx, s.vy);
    if (nsp < fric * dt * 1.6 || nsp < 4) { s.vx = 0; s.vy = 0; s.moving = false; }
    s.x += s.vx * dt; s.y += s.vy * dt;
    s.rot += s.spin * dt * 0.55;
    maxSpeed = Math.max(maxSpeed, Math.hypot(s.vx, s.vy));
  }
  // Stone-stone collisions (few stones: O(n^2) is plenty).
  for (let i = 0; i < stones.length; i++) {
    const a = stones[i]; if (a.dead) continue;
    for (let j = i + 1; j < stones.length; j++) {
      const b = stones[j]; if (b.dead) continue;
      const dx = b.x - a.x, dy = b.y - a.y;
      const d2 = dx * dx + dy * dy, min = STONE_R * 2;
      if (d2 >= min * min || d2 === 0) continue;
      const d = Math.sqrt(d2), nx = dx / d, ny = dy / d;
      const push = (min - d) / 2;
      a.x -= nx * push; a.y -= ny * push;
      b.x += nx * push; b.y += ny * push;
      const van = a.vx * nx + a.vy * ny, vbn = b.vx * nx + b.vy * ny;
      const rel = van - vbn;
      if (rel <= 0) continue;
      const rest = 0.93;
      const impulse = rel * (1 + rest) / 2;
      a.vx -= impulse * nx; a.vy -= impulse * ny;
      b.vx += impulse * nx; b.vy += impulse * ny;
      a.moving = b.moving = true;
      a.hit = b.hit = true;
      const spinHand = clamp((a.spin - b.spin) * 0.18, -0.5, 0.5);
      b.spin += spinHand; a.spin -= spinHand * 0.6;
      if (stones === G.stones && rel > 26) {
        Snd.clack(rel);
        spawnIceChips((a.x + b.x) / 2, (a.y + b.y) / 2, Math.min(14, rel / 22));
      }
    }
  }
  return maxSpeed;
}

function cloneStones(list) {
  return list.filter(s => !s.dead).map(s => ({ ...s, vx: 0, vy: 0, moving: false }));
}

// Simulate a throw on a cloned sheet; returns the final stone list. Shared by
// the aim-preview dots, the AI search and the self-test, so what you preview
// is exactly the physics you get.
function simulate(stones, team, angle, speed, curl, sweepAt) {
  const sim = cloneStones(stones);
  const thrown = newStone(team, HACK_X, CY);
  thrown.vx = Math.cos(angle) * speed;
  thrown.vy = Math.sin(angle) * speed;
  thrown.spin = curl; thrown.moving = true;
  sim.push(thrown);
  const path = [];
  const dt = 1 / 160;
  for (let t = 0; t < 14; t += dt) {
    const sweeping = sweepAt && thrown.moving && Math.hypot(thrown.vx, thrown.vy) < sweepAt;
    stepPhysics(sim, dt, sweeping ? thrown : null);
    if (path.length === 0 || dist(path[path.length - 1], thrown) > 26) path.push({ x: thrown.x, y: thrown.y });
    if (!sim.some(s => s.moving)) break;
  }
  applyRemovals(sim, thrown);
  return { stones: sim, thrown, path };
}

// Simplified house rules, stated in the help: a stone that stops short of the
// far hog line without touching another stone is hogged out; anything fully
// past the back line or off the side of the sheet is removed.
function applyRemovals(stones, thrown) {
  for (const s of stones) {
    if (s.dead) continue;
    if (s.x - STONE_R > BACK_X || s.y < SHEET.y0 + 4 || s.y > SHEET.y1 - 4 || s.x < SHEET.x0) s.dead = true;
  }
  if (thrown && !thrown.dead && !thrown.hit && thrown.x + STONE_R < HOG_FAR) thrown.dead = true;
}

// Who is counting right now: closest team, and how many of theirs beat the
// other side's best. Only stones touching the house can score.
function scoreState(stones) {
  const inHouse = liveStones(stones)
    .map(s => ({ s, d: dist(s, BUTTON) }))
    .filter(e => e.d <= RINGS[0] + STONE_R)
    .sort((a, b) => a.d - b.d);
  if (!inHouse.length) return { team: -1, count: 0, counting: [], best: [Infinity, Infinity] };
  const best = [Infinity, Infinity];
  for (const e of inHouse) best[e.s.team] = Math.min(best[e.s.team], e.d);
  const team = inHouse[0].s.team;
  const counting = inHouse.filter(e => e.s.team === team && e.d < best[1 - team]).map(e => e.s);
  return { team, count: counting.length, counting, best };
}

// Position evaluation for the AI: counting stones are king, shot stone and
// guards help, opponent counters hurt double.
function evaluate(stones, team) {
  const st = scoreState(stones);
  let v = 0;
  if (st.team === team) v += 100 + st.count * 55;
  else if (st.team === 1 - team) v -= 100 + st.count * 65;
  for (const s of liveStones(stones)) {
    const d = dist(s, BUTTON);
    const mine = s.team === team;
    if (d <= RINGS[0] + STONE_R) v += (mine ? 1 : -1.15) * (26 - d / 9);
    else if (s.x > HOG_FAR - 190 && s.x < HOUSE_X - RINGS[0] && Math.abs(s.y - CY) < 120) {
      v += mine ? 7 : -8; // a guard in front of the house
    }
  }
  return v;
}

// The AI skip searches angle × weight × curl over full simulations — draws,
// guards, freezes and takeouts all fall out of the same evaluation — then
// adds execution noise scaled by difficulty.
function aiChooseShot(team) {
  const diff = DIFFS[G.difficulty];
  let best = null;
  for (const curl of [-1, 1]) {
    for (let ai = -7; ai <= 7; ai++) {
      const angle = ai * 0.011;
      for (let speed = 330; speed <= 880; speed += 34) {
        const r = simulate(G.stones, team, angle, speed, curl, 240);
        const v = evaluate(r.stones, team) + rnd() * 0.6;
        if (!best || v > best.v) best = { v, angle, speed, curl };
      }
    }
  }
  best.angle += (rnd() * 2 - 1) * diff.angleNoise;
  best.speed += (rnd() * 2 - 1) * diff.speedNoise;
  return best;
}

// ---------- match flow ----------
function startMatch() {
  G.score = [0, 0]; G.endScores = []; G.end = 1; G.hammer = 0;
  G.history = [];
  startEnd();
  G.screen = 'play';
}
function startEnd() {
  G.stones = []; G.thrown = [0, 0]; G.trails = []; G.particles = [];
  G.turn = 1 - G.hammer;
  G.phase = G.turn === 0 ? 'aim' : 'aiThink';
  G.aiTimer = 1.1; G.aiPlan = null; G.active = null;
  banner('End ' + G.end, TEAMS[G.hammer].name + ' holds the hammer — last stone');
}
function throwStone(team, angle, speed, curl) {
  const s = newStone(team, HACK_X, CY);
  s.vx = Math.cos(angle) * speed;
  s.vy = Math.sin(angle) * speed;
  s.spin = curl; s.moving = true;
  G.stones.push(s);
  G.thrown[team]++;
  G.active = s;
  G.phase = 'slide';
  Snd.release();
  return s;
}
function describeShot(team, before, thrown) {
  const after = scoreState(G.stones);
  const opp = 1 - team;
  if (thrown.dead && !thrown.hit && thrown.x + STONE_R < HOG_FAR) return ['Hogged out', 'Stopped short of the hog line — stone removed'];
  if (thrown.dead && thrown.x - STONE_R > BACK_X) return ['Through the house', 'Too much weight — out the back'];
  if (thrown.dead) return ['Out of play', 'That one left the sheet'];
  const d = dist(thrown, BUTTON);
  if (after.team === team && after.counting.includes(thrown) && d < 34) return ['On the button!', TEAMS[team].name + ' sits shot stone, counting ' + after.count];
  if (before.team === opp && after.team === team) return ['Takeout — house flipped', TEAMS[team].name + ' now counts ' + after.count];
  if (thrown.hit && after.team === team) return ['Hit and stay', TEAMS[team].name + ' counts ' + after.count];
  if (after.team === team) return ['Drawn in', TEAMS[team].name + ' counts ' + after.count];
  if (thrown.x > HOG_FAR - 190 && thrown.x < HOUSE_X - RINGS[0] && Math.abs(thrown.y - CY) < 120) return ['Guard up', 'Covering the front of the house'];
  if (after.team === opp) return ['Still ' + TEAMS[opp].name + ' counting', 'They hold ' + after.count + ' — answer needed'];
  return ['Blank house', 'Nobody counting yet'];
}
let shotBefore = null;
function finishSlide() {
  const thrown = G.active;
  applyRemovals(G.stones, thrown);
  Snd.stopSlide();
  const [main, sub] = describeShot(thrown.team, shotBefore || scoreState([]), thrown);
  banner(main, sub);
  G.history.unshift(TEAMS[thrown.team].short + ' · ' + main);
  G.history = G.history.slice(0, 4);
  G.active = null; G.sweeping = false;
  if (G.thrown[0] >= STONES_PER_END && G.thrown[1] >= STONES_PER_END) { finishEnd(); return; }
  G.turn = 1 - G.turn;
  if (G.turn === 0) { G.phase = 'aim'; G.power = 0; }
  else { G.phase = 'aiThink'; G.aiTimer = 1.15; G.aiPlan = null; }
}
function finishEnd() {
  const st = scoreState(G.stones);
  const pts = [0, 0];
  if (st.team >= 0) pts[st.team] = st.count;
  G.score[0] += pts[0]; G.score[1] += pts[1];
  G.endScores.push(pts);
  G.counting = st.counting;
  G.lastEndResult = { pts, team: st.team };
  if (st.team >= 0) G.hammer = 1 - st.team; // scorer gives up the hammer; blank end keeps it
  G.screen = 'endScore';
  if (st.team === 0) Snd.scoreChime(st.count >= 3); else if (st.team === 1) Snd.sadTone();
  say('End ' + G.end + ' over. ' + (st.team < 0 ? 'Blank end.' : TEAMS[st.team].name + ' scores ' + st.count + '.'));
}
function nextAfterEnd() {
  const tied = G.score[0] === G.score[1];
  if (G.end >= ENDS && !tied) { G.screen = 'matchEnd'; return; }
  G.end++;
  startEnd();
  G.screen = 'play';
  if (G.end > ENDS) banner('Extra end', 'Tied match — next score wins the night');
}

// ---------- particles & brush trails ----------
function spawnIceChips(x, y, n) {
  for (let i = 0; i < n; i++) {
    const a = rnd() * 6.28, sp = 30 + rnd() * 130;
    G.particles.push({ x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - 20, life: 0.5 + rnd() * 0.4, r: 1 + rnd() * 2.4, kind: 'chip' });
  }
}
function spawnSweepSpray(x, y, dirx, diry) {
  for (let i = 0; i < 3; i++) {
    G.particles.push({
      x: x + (rnd() - 0.5) * 34, y: y + (rnd() - 0.5) * 34,
      vx: dirx * 60 + (rnd() - 0.5) * 90, vy: diry * 60 + (rnd() - 0.5) * 90,
      life: 0.35 + rnd() * 0.35, r: 1.4 + rnd() * 2.6, kind: 'spray',
    });
  }
}
function updateFx(dt) {
  for (const p of G.particles) { p.x += p.vx * dt; p.y += p.vy * dt; p.vx *= 0.92; p.vy *= 0.92; p.life -= dt; }
  G.particles = G.particles.filter(p => p.life > 0);
  for (const t of G.trails) t.life -= dt * 0.16;
  G.trails = G.trails.filter(t => t.life > 0);
  if (G.bannerT > 0) { G.bannerT -= dt; G.bannerAge += dt; }
}

// ---------- per-frame update ----------
function update(dt) {
  G.time += dt;
  updateFx(dt);
  if (G.screen !== 'play' || G.paused) return;
  if (G.phase === 'charge') {
    G.power += G.chargeDir * dt / 1.45;
    if (G.power >= 1) { G.power = 1; G.chargeDir = -1; }
    if (G.power <= 0) { G.power = 0; G.chargeDir = 1; }
  } else if (G.phase === 'aiThink') {
    G.aiTimer -= dt;
    if (!G.aiPlan && G.aiTimer < 0.75) G.aiPlan = aiChooseShot(1);
    if (G.aiTimer <= 0 && G.aiPlan) {
      shotBefore = scoreState(G.stones);
      throwStone(1, G.aiPlan.angle, G.aiPlan.speed, G.aiPlan.curl);
      G.aiPlan = null;
    }
  } else if (G.phase === 'slide') {
    const s = G.active;
    const speed = Math.hypot(s.vx, s.vy);
    const humanSweep = s.team === 0 && (G.mouse.down || G.keys['s'] || G.keys['arrowdown'] || G.mouse.speed > 900);
    const aiSweep = s.team === 1 && speed < 300 && speed > 40 && s.x > HOG_NEAR && rnd() < DIFFS[G.difficulty].sweep;
    G.sweeping = !!(s.moving && (humanSweep || aiSweep));
    const steps = Math.max(1, Math.round(dt / (1 / 240)));
    for (let i = 0; i < steps; i++) stepPhysics(G.stones, dt / steps, G.sweeping ? s : null);
    if (G.sweeping && s.moving) {
      const sp = Math.max(1, Math.hypot(s.vx, s.vy));
      const bx = s.x + (s.vx / sp) * 34, by = s.y + (s.vy / sp) * 34;
      G.trails.push({ x: bx, y: by, life: 1, a: Math.atan2(s.vy, s.vx) });
      if (G.trails.length > 260) G.trails.shift();
      spawnSweepSpray(bx, by, s.vx / sp, s.vy / sp);
    }
    Snd.setSlide(speed, G.sweeping);
    if (!G.stones.some(st => st.moving)) { G.phase = 'settle'; setTimeout(finishSlide, 650); }
  }
  G.mouse.speed *= 0.82;
}

// ---------- input ----------
function toLogical(e) {
  const r = canvas.getBoundingClientRect();
  return { x: (e.clientX - r.left) / r.width * W, y: (e.clientY - r.top) / r.height * H };
}
canvas.addEventListener('pointermove', e => {
  const p = toLogical(e);
  G.mouse.speed = Math.hypot(p.x - G.mouse.lastX, p.y - G.mouse.lastY) * 60;
  G.mouse.lastX = p.x; G.mouse.lastY = p.y;
  G.mouse.x = p.x; G.mouse.y = p.y;
  if (G.screen === 'play' && (G.phase === 'aim' || G.phase === 'charge')) {
    G.aimAngle = clamp(Math.atan2(p.y - CY, Math.max(60, p.x - HACK_X)), -0.17, 0.17);
  }
});
canvas.addEventListener('pointerdown', e => {
  Snd.unlockAudio();
  const p = toLogical(e);
  G.mouse.down = true; G.mouse.x = p.x; G.mouse.y = p.y;
  if (G.screen === 'title') { titleClick(p); return; }
  if (G.screen === 'endScore') { Snd.uiClick(); nextAfterEnd(); return; }
  if (G.screen === 'matchEnd') { Snd.uiClick(); G.screen = 'title'; return; }
  if (G.paused) return;
  if (G.phase === 'aim' && G.turn === 0) {
    G.phase = 'charge'; G.power = 0; G.chargeDir = 1;
    G.aimAngle = clamp(Math.atan2(p.y - CY, Math.max(60, p.x - HACK_X)), -0.17, 0.17);
  }
});
window.addEventListener('pointerup', () => {
  const wasDown = G.mouse.down;
  G.mouse.down = false;
  if (wasDown && G.screen === 'play' && G.phase === 'charge' && !G.paused) {
    shotBefore = scoreState(G.stones);
    throwStone(0, G.aimAngle, 250 + G.power * 640, G.curl);
  }
});
window.addEventListener('keydown', e => {
  const k = e.key.toLowerCase();
  G.keys[k] = true;
  Snd.unlockAudio();
  if (k === 'a' || k === 'arrowleft') G.curl = -1;
  if (k === 'd' || k === 'arrowright') G.curl = 1;
  if (k === 'm') Snd.toggleMute();
  if (k === 'p' || k === 'escape') { if (G.screen === 'play') G.paused = !G.paused; }
  if (k === 'r' && (G.screen === 'play' || G.screen === 'matchEnd')) { G.paused = false; startMatch(); }
  if (k === ' ' && G.screen === 'play' && G.phase === 'aim' && G.turn === 0 && !G.paused) {
    G.phase = 'charge'; G.power = 0; G.chargeDir = 1; e.preventDefault();
  }
  if (k === 'enter') {
    if (G.screen === 'title') startMatch();
    else if (G.screen === 'endScore') nextAfterEnd();
    else if (G.screen === 'matchEnd') G.screen = 'title';
  }
  if (G.screen === 'title' && ['1', '2', '3'].includes(k)) G.difficulty = parseInt(k, 10) - 1;
});
window.addEventListener('keyup', e => {
  const k = e.key.toLowerCase();
  G.keys[k] = false;
  if (k === ' ' && G.screen === 'play' && G.phase === 'charge' && !G.paused) {
    shotBefore = scoreState(G.stones);
    throwStone(0, G.aimAngle, 250 + G.power * 640, G.curl);
  }
});
const titleButtons = { diff: [], start: null };
function titleClick(p) {
  for (let i = 0; i < 3; i++) {
    const b = titleButtons.diff[i];
    if (b && p.x > b.x && p.x < b.x + b.w && p.y > b.y && p.y < b.y + b.h) { G.difficulty = i; Snd.uiClick(); return; }
  }
  const s = titleButtons.start;
  if (s && p.x > s.x && p.x < s.x + s.w && p.y > s.y && p.y < s.y + s.h) { Snd.uiClick(); startMatch(); }
}

// ---------- painted night-sheet backdrop (rendered once, offscreen) ----------
const LANTERNS = [];
let backdrop = null;
function roundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r); c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r); c.arcTo(x, y, x + w, y, r);
  c.closePath();
}
function paintBackdrop() {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const b = c.getContext('2d');
  // Night sky / snowfield surround.
  const sky = b.createLinearGradient(0, 0, 0, H);
  sky.addColorStop(0, '#0b1626'); sky.addColorStop(0.55, '#12233a'); sky.addColorStop(1, '#0d1a2c');
  b.fillStyle = sky; b.fillRect(0, 0, W, H);
  // Stars.
  for (let i = 0; i < 150; i++) {
    b.fillStyle = 'rgba(220,235,255,' + (0.25 + rnd() * 0.7) + ')';
    b.fillRect(rnd() * W, rnd() * 92, rnd() < 0.12 ? 2.4 : 1.4, rnd() < 0.12 ? 2.4 : 1.4);
  }
  // Moon.
  const moon = b.createRadialGradient(1188, 44, 4, 1188, 44, 60);
  moon.addColorStop(0, 'rgba(245,248,255,0.95)'); moon.addColorStop(0.35, 'rgba(200,220,255,0.35)'); moon.addColorStop(1, 'rgba(200,220,255,0)');
  b.fillStyle = moon; b.beginPath(); b.arc(1188, 44, 60, 0, 6.29); b.fill();
  b.fillStyle = '#eef3ff'; b.beginPath(); b.arc(1188, 44, 17, 0, 6.29); b.fill();
  b.fillStyle = 'rgba(180,195,225,0.5)';
  b.beginPath(); b.arc(1181, 39, 4, 0, 6.29); b.fill();
  b.beginPath(); b.arc(1194, 51, 3, 0, 6.29); b.fill();
  // Pine silhouettes along the top and bottom edges.
  const pine = (x, y, s, tone) => {
    b.fillStyle = tone;
    for (let i = 0; i < 3; i++) {
      const wdt = s * (1 - i * 0.24), yy = y - i * s * 0.52;
      b.beginPath();
      b.moveTo(x - wdt / 2, yy); b.lineTo(x + wdt / 2, yy); b.lineTo(x, yy - s * 0.85);
      b.closePath(); b.fill();
    }
    b.fillRect(x - s * 0.05, y, s * 0.1, s * 0.3);
  };
  for (let x = 6; x < W; x += 34 + rnd() * 30) pine(x, 104 + rnd() * 6, 34 + rnd() * 30, 'rgba(10,26,34,0.9)');
  for (let x = 10; x < W; x += 40 + rnd() * 34) pine(x, 726, 40 + rnd() * 34, 'rgba(8,20,28,0.95)');
  // Snow banks framing the sheet.
  b.fillStyle = '#16283f';
  roundRect(b, SHEET.x0 - 26, SHEET.y0 - 22, SHEET.x1 - SHEET.x0 + 52, SHEET.y1 - SHEET.y0 + 44, 26); b.fill();
  // Wooden side boards.
  const board = b.createLinearGradient(0, SHEET.y0 - 16, 0, SHEET.y0);
  board.addColorStop(0, '#5a3d24'); board.addColorStop(1, '#3d2817');
  b.fillStyle = board;
  b.fillRect(SHEET.x0 - 14, SHEET.y0 - 16, SHEET.x1 - SHEET.x0 + 28, 16);
  b.fillRect(SHEET.x0 - 14, SHEET.y1, SHEET.x1 - SHEET.x0 + 28, 16);
  b.fillStyle = 'rgba(255,214,150,0.85)';
  b.font = '700 11px Georgia, serif'; b.textAlign = 'center';
  for (const tx of [250, 520, 790]) b.fillText('· LANTERN ICE CLUB · EST. 1962 ·', tx, SHEET.y0 - 4.5);
  for (const tx of [380, 660, 940]) b.fillText('· EMBER & ICE · NIGHT LEAGUE ·', tx, SHEET.y1 + 12);
  // The ice itself: pale blue with a soft centre sheen.
  const ice = b.createLinearGradient(SHEET.x0, SHEET.y0, SHEET.x1, SHEET.y1);
  ice.addColorStop(0, '#cfe6f2'); ice.addColorStop(0.45, '#e8f4fa'); ice.addColorStop(1, '#d7ecf6');
  b.fillStyle = ice;
  b.fillRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  const sheen = b.createRadialGradient(HOUSE_X, CY, 40, HOUSE_X, CY, 620);
  sheen.addColorStop(0, 'rgba(255,255,255,0.5)'); sheen.addColorStop(1, 'rgba(255,255,255,0)');
  b.fillStyle = sheen; b.fillRect(SHEET.x0, SHEET.y0, SHEET.x1 - SHEET.x0, SHEET.y1 - SHEET.y0);
  for (let i = 0; i < 9; i++) {
    if (i % 2) continue;
    b.fillStyle = 'rgba(150,195,225,0.10)';
    b.fillRect(SHEET.x0 + i * (SHEET.x1 - SHEET.x0) / 9, SHEET.y0, (SHEET.x1 - SHEET.x0) / 9, SHEET.y1 - SHEET.y0);
  }
  // Pebble texture + old skate scratches.
  for (let i = 0; i < 2600; i++) {
    b.fillStyle = 'rgba(255,255,255,' + (0.05 + rnd() * 0.16) + ')';
    b.fillRect(SHEET.x0 + rnd() * (SHEET.x1 - SHEET.x0), SHEET.y0 + rnd() * (SHEET.y1 - SHEET.y0), 1.6, 1.6);
  }
  b.strokeStyle = 'rgba(140,175,200,0.35)'; b.lineWidth = 1;
  for (let i = 0; i < 90; i++) {
    const x = SHEET.x0 + rnd() * (SHEET.x1 - SHEET.x0), y = SHEET.y0 + rnd() * (SHEET.y1 - SHEET.y0);
    const a = (rnd() - 0.5) * 0.7, len = 24 + rnd() * 90;
    b.beginPath(); b.moveTo(x, y); b.lineTo(x + Math.cos(a) * len, y + Math.sin(a) * len); b.stroke();
  }
  // House rings: club colours, crimson and teal, white between.
  const ringCols = ['#17557e', '#f4f9fc', '#c22f42', '#f4f9fc'];
  for (let i = 0; i < 4; i++) {
    b.fillStyle = ringCols[i];
    b.beginPath(); b.arc(HOUSE_X, CY, RINGS[i], 0, 6.29); b.fill();
  }
  b.fillStyle = '#173a56';
  b.beginPath(); b.arc(HOUSE_X, CY, 7, 0, 6.29); b.fill();
  b.strokeStyle = 'rgba(23,58,86,0.35)'; b.lineWidth = 2;
  b.beginPath(); b.arc(HOUSE_X, CY, RINGS[0], 0, 6.29); b.stroke();
  // Sheet lines.
  const line = (x, col, wdt, dash) => {
    b.strokeStyle = col; b.lineWidth = wdt; b.setLineDash(dash || []);
    b.beginPath(); b.moveTo(x, SHEET.y0); b.lineTo(x, SHEET.y1); b.stroke(); b.setLineDash([]);
  };
  line(HOG_NEAR, 'rgba(194,47,66,0.75)', 7);
  line(HOG_FAR, 'rgba(194,47,66,0.85)', 7);
  line(HOUSE_X, 'rgba(23,85,126,0.5)', 3);
  line(BACK_X, 'rgba(23,85,126,0.55)', 4);
  b.strokeStyle = 'rgba(23,85,126,0.4)'; b.lineWidth = 3;
  b.beginPath(); b.moveTo(SHEET.x0, CY); b.lineTo(SHEET.x1, CY); b.stroke();
  b.fillStyle = 'rgba(23,58,86,0.65)';
  b.font = '700 12px system-ui, sans-serif'; b.textAlign = 'center';
  b.save(); b.translate(HOG_FAR - 12, CY); b.rotate(-Math.PI / 2); b.fillText('HOG LINE', 0, 0); b.restore();
  b.save(); b.translate(BACK_X + 14, CY); b.rotate(-Math.PI / 2); b.fillText('BACK LINE', 0, 0); b.restore();
  // The hack: two rubber footholds at the delivery end.
  b.fillStyle = '#22303e';
  roundRect(b, HACK_X - 26, CY - 30, 34, 15, 5); b.fill();
  roundRect(b, HACK_X - 26, CY + 15, 34, 15, 5); b.fill();
  b.fillStyle = 'rgba(255,255,255,0.25)';
  b.fillRect(HACK_X - 22, CY - 27, 26, 3); b.fillRect(HACK_X - 22, CY + 18, 26, 3);
  // Lanterns on posts along both boards (glow animated per-frame).
  LANTERNS.length = 0;
  for (const lx of [150, 430, 710, 990, 1170]) LANTERNS.push({ x: lx, y: SHEET.y0 - 30, phase: rnd() * 6.28 });
  for (const lx of [290, 570, 850, 1100]) LANTERNS.push({ x: lx, y: SHEET.y1 + 30, phase: rnd() * 6.28 });
  for (const l of LANTERNS) {
    b.strokeStyle = '#2a1c10'; b.lineWidth = 4;
    b.beginPath(); b.moveTo(l.x, l.y + 26); b.lineTo(l.x, l.y + 4); b.stroke();
    b.fillStyle = '#3a2413';
    roundRect(b, l.x - 9, l.y - 14, 18, 20, 4); b.fill();
    b.fillStyle = '#ffd98a';
    roundRect(b, l.x - 6, l.y - 11, 12, 14, 3); b.fill();
  }
  backdrop = c;
}
function drawLanternGlow() {
  for (const l of LANTERNS) {
    const flick = 0.82 + Math.sin(G.time * 7 + l.phase) * 0.1 + Math.sin(G.time * 13.7 + l.phase * 2) * 0.08;
    const g = ctx.createRadialGradient(l.x, l.y - 4, 2, l.x, l.y - 4, 74 * flick);
    g.addColorStop(0, 'rgba(255,196,96,' + 0.5 * flick + ')');
    g.addColorStop(1, 'rgba(255,170,60,0)');
    ctx.fillStyle = g;
    ctx.beginPath(); ctx.arc(l.x, l.y - 4, 74 * flick, 0, 6.29); ctx.fill();
  }
}

// ---------- stone & broom rendering ----------
function drawStone(s, highlight) {
  const t = TEAMS[s.team];
  // Soft contact shadow, offset away from the lanterns.
  ctx.fillStyle = 'rgba(18,42,66,0.35)';
  ctx.beginPath(); ctx.ellipse(s.x + 4, s.y + 7, STONE_R + 2, STONE_R * 0.82, 0, 0, 6.29); ctx.fill();
  if (highlight) {
    ctx.strokeStyle = 'rgba(255,205,64,' + (0.75 + Math.sin(G.time * 5) * 0.25) + ')';
    ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R + 7, 0, 6.29); ctx.stroke();
  }
  // Granite body.
  const body = ctx.createRadialGradient(s.x - 6, s.y - 7, 3, s.x, s.y, STONE_R + 2);
  body.addColorStop(0, '#9fb2c0'); body.addColorStop(0.55, '#64798a'); body.addColorStop(1, '#3c4e5e');
  ctx.fillStyle = body;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R, 0, 6.29); ctx.fill();
  ctx.strokeStyle = 'rgba(20,34,48,0.65)'; ctx.lineWidth = 1.6; ctx.stroke();
  // Speckle.
  ctx.fillStyle = 'rgba(230,240,248,0.5)';
  for (let i = 0; i < 7; i++) {
    const a = s.rot + i * 2.4, r = 5 + (i % 3) * 4.4;
    ctx.fillRect(s.x + Math.cos(a) * r, s.y + Math.sin(a) * r, 1.7, 1.7);
  }
  // Coloured top + handle bar, rotated by the stone's spin.
  const top = ctx.createRadialGradient(s.x - 4, s.y - 5, 2, s.x, s.y, STONE_R * 0.78);
  top.addColorStop(0, t.light); top.addColorStop(0.6, t.color); top.addColorStop(1, t.dark);
  ctx.fillStyle = top;
  ctx.beginPath(); ctx.arc(s.x, s.y, STONE_R * 0.76, 0, 6.29); ctx.fill();
  ctx.save();
  ctx.translate(s.x, s.y); ctx.rotate(s.rot);
  ctx.fillStyle = 'rgba(255,255,255,0.92)';
  roundRect(ctx, -11, -3.4, 22, 6.8, 3.4); ctx.fill();
  ctx.fillStyle = t.dark;
  ctx.beginPath(); ctx.arc(0, 0, 4.6, 0, 6.29); ctx.fill();
  // Team emblem: flame for Ember, snowflake for Frost.
  ctx.strokeStyle = '#ffffff'; ctx.fillStyle = '#ffffff'; ctx.lineWidth = 1.8;
  if (t.icon === 'flame') {
    ctx.beginPath();
    ctx.moveTo(0, -3.6);
    ctx.quadraticCurveTo(3.4, 0.4, 1.8, 2.8);
    ctx.quadraticCurveTo(0.8, 4.2, -0.6, 3.6);
    ctx.quadraticCurveTo(-3.2, 2.2, -1.6, -0.6);
    ctx.quadraticCurveTo(-0.8, -2.2, 0, -3.6);
    ctx.fill();
  } else {
    for (let i = 0; i < 3; i++) {
      const a = i * Math.PI / 3;
      ctx.beginPath();
      ctx.moveTo(-Math.cos(a) * 3.8, -Math.sin(a) * 3.8);
      ctx.lineTo(Math.cos(a) * 3.8, Math.sin(a) * 3.8);
      ctx.stroke();
    }
  }
  ctx.restore();
  // Ice glint.
  ctx.fillStyle = 'rgba(255,255,255,0.75)';
  ctx.beginPath(); ctx.ellipse(s.x - 7, s.y - 9, 4.6, 2.4, -0.6, 0, 6.29); ctx.fill();
}
function drawBroom(x, y, angle, team) {
  const wob = Math.sin(G.time * 26) * 9;
  ctx.save();
  ctx.translate(x, y); ctx.rotate(angle + Math.PI / 2);
  ctx.translate(wob, 0);
  // Handle angling away from the stone.
  ctx.strokeStyle = '#7a4b21'; ctx.lineWidth = 5; ctx.lineCap = 'round';
  ctx.beginPath(); ctx.moveTo(0, -6); ctx.lineTo(16, -64); ctx.stroke();
  // Brush head with bristles.
  ctx.fillStyle = TEAMS[team].color;
  roundRect(ctx, -27, -10, 54, 13, 5); ctx.fill();
  ctx.strokeStyle = 'rgba(240,230,200,0.95)'; ctx.lineWidth = 2;
  for (let i = -24; i <= 24; i += 4) {
    ctx.beginPath(); ctx.moveTo(i, 3); ctx.lineTo(i + Math.sin(G.time * 26 + i) * 2.4, 13); ctx.stroke();
  }
  ctx.restore();
}
function drawTrailsAndParticles() {
  for (const t of G.trails) {
    ctx.save();
    ctx.translate(t.x, t.y); ctx.rotate(t.a + Math.PI / 2);
    ctx.fillStyle = 'rgba(120,180,215,' + 0.4 * t.life + ')';
    roundRect(ctx, -28, -7, 56, 14, 7); ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,' + 0.62 * t.life + ')';
    roundRect(ctx, -26, -5, 52, 10, 5); ctx.fill();
    ctx.restore();
  }
  for (const p of G.particles) {
    ctx.fillStyle = 'rgba(245,252,255,' + clamp(p.life * 1.6, 0, 0.9) + ')';
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r, 0, 6.29); ctx.fill();
  }
}

// ---------- broadcast scorebug HUD ----------
function drawHammerIcon(x, y, scale, col) {
  ctx.save(); ctx.translate(x, y); ctx.scale(scale, scale); ctx.rotate(-0.5);
  ctx.fillStyle = col;
  roundRect(ctx, -2.2, -2, 4.4, 15, 2); ctx.fill();          // handle
  roundRect(ctx, -8, -9, 16, 8, 2.5); ctx.fill();            // head
  ctx.restore();
}
function drawScorebug() {
  const x = 330, y = 12, w = 620, h = 66;
  ctx.fillStyle = 'rgba(8,18,32,0.88)';
  roundRect(ctx, x, y, w, h, 14); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,120,0.55)'; ctx.lineWidth = 1.6; ctx.stroke();
  // Team blocks.
  for (const t of TEAMS) {
    const bx = t.id === 0 ? x + 16 : x + w - 196;
    ctx.fillStyle = t.color;
    roundRect(ctx, bx, y + 10, 8, 46, 4); ctx.fill();
    ctx.textAlign = 'left';
    ctx.fillStyle = '#ffffff';
    ctx.font = '800 25px system-ui, sans-serif';
    ctx.fillText(t.name, bx + 18, y + 34);
    ctx.font = '600 12.5px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(210,228,245,0.9)';
    ctx.fillText(t.id === 0 ? 'YOU' : DIFFS[G.difficulty].name.toUpperCase(), bx + 18, y + 52);
    // Stones remaining as dots.
    for (let i = 0; i < STONES_PER_END; i++) {
      const dx = bx + 112 + i * 13, dy = y + 26;
      ctx.beginPath(); ctx.arc(dx, dy, 5, 0, 6.29);
      if (i < stonesLeft(t.id)) { ctx.fillStyle = t.light; ctx.fill(); }
      else { ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.4; ctx.stroke(); }
    }
    if (G.hammer === t.id) {
      drawHammerIcon(bx + 122, y + 48, 0.95, '#ffd264');
      ctx.fillStyle = '#ffd264'; ctx.font = '700 11px system-ui, sans-serif';
      ctx.fillText('HAMMER', bx + 136, y + 52);
    }
  }
  // Centre: score + end.
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffffff';
  ctx.font = '800 38px system-ui, sans-serif';
  ctx.fillText(G.score[0] + ' – ' + G.score[1], x + w / 2, y + 40);
  ctx.fillStyle = '#ffd98a';
  ctx.font = '700 14px system-ui, sans-serif';
  ctx.fillText('END ' + Math.min(G.end, ENDS) + ' / ' + ENDS + (G.end > ENDS ? ' · EXTRA' : ''), x + w / 2, y + 60);
  // Counting-now pill under the bug.
  const st = scoreState(G.stones);
  if (st.team >= 0 && G.screen === 'play') {
    const label = TEAMS[st.team].name + ' COUNTING ' + st.count;
    ctx.font = '700 13px system-ui, sans-serif';
    const tw = ctx.measureText(label).width + 30;
    ctx.fillStyle = TEAMS[st.team].dark;
    roundRect(ctx, x + w / 2 - tw / 2, y + h + 6, tw, 24, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.fillText(label, x + w / 2, y + h + 22);
  }
}
function drawBottomBar() {
  ctx.fillStyle = 'rgba(8,18,32,0.82)';
  roundRect(ctx, 64, 678, 1152, 34, 10); ctx.fill();
  ctx.textAlign = 'left';
  ctx.fillStyle = 'rgba(225,238,250,0.95)';
  ctx.font = '600 15.5px system-ui, sans-serif';
  let hint = '';
  if (G.screen === 'play') {
    if (G.paused) hint = 'Paused — P to resume · R restart match';
    else if (G.phase === 'aim') hint = 'Aim with the mouse · A/D picks curl · HOLD mouse or SPACE to charge, release to throw';
    else if (G.phase === 'charge') hint = 'Release to throw — watch the preview dots bend with the curl';
    else if (G.phase === 'slide' && G.active && G.active.team === 0) hint = 'SWEEP! Hold mouse / S or scrub the mouse — sweeping carries the stone farther and straighter';
    else if (G.phase === 'slide') hint = 'Frost stone sliding…';
    else if (G.phase === 'aiThink') hint = 'Frost skip is reading the ice…';
    else hint = 'Stone settling…';
  }
  ctx.fillText(hint, 84, 700);
  ctx.textAlign = 'right';
  ctx.fillStyle = 'rgba(190,212,232,0.85)';
  ctx.font = '600 13px system-ui, sans-serif';
  ctx.fillText((Snd.isMuted() ? 'M unmute' : 'M mute') + ' · P pause · R restart', 1196, 700);
}
function drawPowerAndCurl() {
  if (G.screen !== 'play' || (G.phase !== 'aim' && G.phase !== 'charge')) return;
  const x = 84, y = 552, w = 250, h = 20;
  ctx.fillStyle = 'rgba(8,18,32,0.85)';
  roundRect(ctx, x - 12, y - 44, w + 24, 112, 12); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,120,0.4)'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.textAlign = 'left';
  ctx.fillStyle = '#ffd98a'; ctx.font = '700 13px system-ui, sans-serif';
  ctx.fillText('THROW WEIGHT', x, y - 24);
  ctx.fillStyle = 'rgba(255,255,255,0.16)';
  roundRect(ctx, x, y, w, h, 9); ctx.fill();
  const grad = ctx.createLinearGradient(x, 0, x + w, 0);
  grad.addColorStop(0, '#39c2a5'); grad.addColorStop(0.55, '#ffd264'); grad.addColorStop(1, '#e33e4e');
  ctx.fillStyle = grad;
  if (G.power > 0.01) { roundRect(ctx, x, y, w * G.power, h, 9); ctx.fill(); }
  // Draw-weight marker: the power that stops on the button, unswept.
  const drawSpeed = Math.sqrt(2 * FRICTION * (HOUSE_X - HACK_X));
  const drawPower = (drawSpeed - 250) / 640;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(x + w * drawPower - 1.5, y - 5, 3, h + 10);
  ctx.font = '600 11px system-ui, sans-serif'; ctx.textAlign = 'center';
  ctx.fillText('draw', x + w * drawPower, y + h + 16);
  ctx.fillText('guard', x + w * 0.06, y + h + 16);
  ctx.fillText('takeout', x + w * 0.93, y + h + 16);
  // Curl selector.
  ctx.textAlign = 'left'; ctx.fillStyle = '#ffd98a'; ctx.font = '700 13px system-ui, sans-serif';
  ctx.fillText('CURL', x, y + 52);
  for (const cdir of [-1, 1]) {
    const bx = x + 52 + (cdir + 1) / 2 * 96;
    ctx.fillStyle = G.curl === cdir ? '#e33e4e' : 'rgba(255,255,255,0.14)';
    roundRect(ctx, bx, y + 36, 88, 24, 8); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 13px system-ui, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText(cdir < 0 ? 'A  ◀ in-turn' : 'out-turn ▶  D', bx + 44, y + 52);
    ctx.textAlign = 'left';
  }
}
function drawBanner() {
  if (G.bannerT <= 0 || !G.banner) return;
  // Fade in over the first moments, out over the last half second. (Age is
  // tracked separately: deriving it from the countdown left fresh banners
  // nearly invisible.)
  const a = Math.min(clamp(G.bannerAge / 0.18, 0, 1), clamp(G.bannerT / 0.5, 0, 1));
  ctx.save();
  ctx.globalAlpha = a;
  ctx.font = '800 40px Georgia, serif';
  const titleW = ctx.measureText(G.banner).width;
  ctx.font = '600 16.5px system-ui, sans-serif';
  const subW = G.bannerSub ? ctx.measureText(G.bannerSub).width : 0;
  const tw = Math.max(titleW, subW, 320) + 70;
  const x = W / 2 - tw / 2, y = 118;
  ctx.fillStyle = 'rgba(8,18,32,0.82)';
  roundRect(ctx, x, y, tw, G.bannerSub ? 86 : 62, 16); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,120,0.65)'; ctx.lineWidth = 1.6; ctx.stroke();
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffe9bd';
  ctx.font = '800 40px Georgia, serif';
  ctx.fillText(G.banner, W / 2, y + 44);
  if (G.bannerSub) {
    ctx.font = '600 16.5px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(225,238,250,0.95)';
    ctx.fillText(G.bannerSub, W / 2, y + 70);
  }
  ctx.restore();
}
function drawHistory() {
  if (!G.history.length || G.screen !== 'play') return;
  ctx.textAlign = 'left';
  ctx.font = '600 13px system-ui, sans-serif';
  G.history.forEach((line, i) => {
    ctx.fillStyle = 'rgba(8,18,32,' + (0.62 - i * 0.12) + ')';
    const wdt = ctx.measureText(line).width + 22;
    roundRect(ctx, 76, 150 + i * 30, wdt, 24, 8); ctx.fill();
    ctx.fillStyle = 'rgba(230,242,252,' + (0.95 - i * 0.16) + ')';
    ctx.fillText(line, 87, 166 + i * 30);
  });
}

// ---------- aim preview ----------
function drawAimPreview() {
  if (G.screen !== 'play') return;
  let angle, speed, curl, team;
  if (G.phase === 'aim' || G.phase === 'charge') {
    angle = G.aimAngle; curl = G.curl; team = 0;
    speed = G.phase === 'charge' ? 250 + G.power * 640
      : Math.sqrt(2 * FRICTION * (HOUSE_X - HACK_X));
  } else if (G.phase === 'aiThink' && G.aiPlan) {
    angle = G.aiPlan.angle; speed = G.aiPlan.speed; curl = G.aiPlan.curl; team = 1;
  } else return;
  const sim = simulate(G.stones, team, angle, speed, curl, 0);
  sim.path.forEach((p, i) => {
    const f = i / Math.max(1, sim.path.length - 1);
    ctx.fillStyle = TEAMS[team].color;
    ctx.globalAlpha = 0.85 - f * 0.55;
    ctx.beginPath(); ctx.arc(p.x, p.y, 5.2 - f * 2.2, 0, 6.29); ctx.fill();
  });
  ctx.globalAlpha = 1;
  // Ghost of where the thrown stone comes to rest.
  if (!sim.thrown.dead) {
    ctx.strokeStyle = TEAMS[team].color; ctx.lineWidth = 2.4;
    ctx.setLineDash([6, 5]);
    ctx.beginPath(); ctx.arc(sim.thrown.x, sim.thrown.y, STONE_R, 0, 6.29); ctx.stroke();
    ctx.setLineDash([]);
  }
  // Stone waiting in the hack + delivery arrow.
  drawStone({ x: HACK_X, y: CY, team, rot: G.time * 0.4 }, false);
}

// ---------- overlays ----------
function panel(x, y, w, h) {
  ctx.fillStyle = 'rgba(7,16,30,0.9)';
  roundRect(ctx, x, y, w, h, 20); ctx.fill();
  ctx.strokeStyle = 'rgba(255,205,120,0.6)'; ctx.lineWidth = 1.8; ctx.stroke();
}
function drawTitle() {
  ctx.fillStyle = 'rgba(5,11,22,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(290, 92, 700, 536);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd98a';
  ctx.font = '700 17px system-ui, sans-serif';
  ctx.fillText('L A N T E R N   I C E   C L U B   ·   N I G H T   L E A G U E', W / 2, 146);
  ctx.font = '800 74px Georgia, serif';
  ctx.fillStyle = '#ffffff';
  ctx.fillText('Ember & Ice', W / 2, 222);
  ctx.font = 'italic 600 24px Georgia, serif';
  ctx.fillStyle = '#bfe0f2';
  ctx.fillText('lantern curling under the pines', W / 2, 258);
  ctx.font = '600 17px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(232,243,252,0.96)';
  const lines = [
    'You skip EMBER (crimson) against the FROST AI (teal).',
    '6 stones each per end · 4 ends · hammer throws last.',
    '',
    'Aim with the mouse — A / D chooses the curl.',
    'Hold mouse or SPACE to charge weight, release to throw.',
    'While your stone slides: hold / scrub to SWEEP it home.',
    'Closest stones to the button score. Short of the hog',
    'line untouched, or out the back, and the stone is gone.',
  ];
  lines.forEach((l, i) => ctx.fillText(l, W / 2, 302 + i * 27));
  // Difficulty buttons.
  titleButtons.diff = [];
  DIFFS.forEach((d, i) => {
    const bx = W / 2 - 288 + i * 196, by = 528, bw = 184, bh = 44;
    titleButtons.diff.push({ x: bx, y: by, w: bw, h: bh });
    ctx.fillStyle = G.difficulty === i ? '#e33e4e' : 'rgba(255,255,255,0.12)';
    roundRect(ctx, bx, by, bw, bh, 12); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '700 16.5px system-ui, sans-serif';
    ctx.fillText((i + 1) + ' · ' + d.name, bx + bw / 2, by + 28);
  });
  const sx = W / 2 - 150, sy = 588;
  titleButtons.start = { x: sx, y: sy, w: 300, h: 52 };
  const grad = ctx.createLinearGradient(sx, sy, sx, sy + 52);
  grad.addColorStop(0, '#f0566a'); grad.addColorStop(1, '#b81f33');
  ctx.fillStyle = grad;
  roundRect(ctx, sx, sy, 300, 52, 14); ctx.fill();
  ctx.fillStyle = '#fff'; ctx.font = '800 21px system-ui, sans-serif';
  ctx.fillText('▶  FIRST END  (Enter)', W / 2, sy + 34);
}
function drawEndScore() {
  ctx.fillStyle = 'rgba(5,11,22,0.45)';
  ctx.fillRect(0, 0, W, H);
  panel(360, 150, 560, 420);
  const r = G.lastEndResult;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd98a'; ctx.font = '700 16px system-ui, sans-serif';
  ctx.fillText('END ' + G.end + ' COMPLETE', W / 2, 200);
  ctx.font = '800 46px Georgia, serif'; ctx.fillStyle = '#fff';
  ctx.fillText(r.team < 0 ? 'Blank end' : TEAMS[r.team].name + ' scores ' + r.pts[r.team], W / 2, 256);
  ctx.font = '600 16px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(225,238,250,0.92)';
  ctx.fillText(r.team < 0 ? 'Nobody counted — hammer stays with ' + TEAMS[G.hammer].name
    : 'Hammer passes to ' + TEAMS[G.hammer].name + ' for the next end', W / 2, 288);
  // End-by-end scoreboard table.
  const tx = W / 2 - 220, ty = 322, colW = 62;
  ctx.font = '700 15px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(190,212,232,0.9)'; ctx.textAlign = 'left';
  ctx.fillText('TEAM', tx, ty);
  for (let e = 0; e < Math.max(ENDS, G.endScores.length); e++) {
    ctx.textAlign = 'center';
    ctx.fillText(String(e + 1), tx + 110 + e * colW, ty);
  }
  ctx.fillText('TOT', tx + 110 + Math.max(ENDS, G.endScores.length) * colW, ty);
  TEAMS.forEach((t, ti) => {
    const ry = ty + 40 + ti * 44;
    ctx.fillStyle = t.color;
    roundRect(ctx, tx - 6, ry - 20, 8, 28, 4); ctx.fill();
    ctx.fillStyle = '#fff'; ctx.font = '800 19px system-ui, sans-serif'; ctx.textAlign = 'left';
    ctx.fillText(t.name, tx + 12, ry);
    ctx.textAlign = 'center'; ctx.font = '700 19px system-ui, sans-serif';
    G.endScores.forEach((pts, e) => ctx.fillText(String(pts[ti]), tx + 110 + e * colW, ry));
    ctx.font = '800 22px system-ui, sans-serif';
    ctx.fillText(String(G.score[ti]), tx + 110 + Math.max(ENDS, G.endScores.length) * colW, ry);
  });
  ctx.fillStyle = '#ffd98a'; ctx.font = '700 18px system-ui, sans-serif';
  const last = G.end >= ENDS && G.score[0] !== G.score[1];
  ctx.fillText(last ? 'Click / Enter — final result' : 'Click / Enter — next end', W / 2, 528);
}
function drawMatchEnd() {
  ctx.fillStyle = 'rgba(5,11,22,0.55)';
  ctx.fillRect(0, 0, W, H);
  panel(330, 170, 620, 380);
  const winner = G.score[0] > G.score[1] ? 0 : 1;
  ctx.textAlign = 'center';
  ctx.fillStyle = '#ffd98a'; ctx.font = '700 16px system-ui, sans-serif';
  ctx.fillText('FULL TIME AT THE LANTERN ICE CLUB', W / 2, 228);
  ctx.font = '800 58px Georgia, serif'; ctx.fillStyle = '#fff';
  ctx.fillText(TEAMS[winner].name + ' WINS', W / 2, 300);
  ctx.font = '800 44px system-ui, sans-serif';
  ctx.fillText(G.score[0] + ' – ' + G.score[1], W / 2, 362);
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(225,238,250,0.95)';
  ctx.fillText(winner === 0 ? 'The lanterns burn crimson tonight. Well skipped!'
    : 'Frost takes the night — run it back, skip.', W / 2, 404);
  ctx.fillStyle = '#ffd98a'; ctx.font = '700 18px system-ui, sans-serif';
  ctx.fillText('Click / Enter — back to the clubhouse · R — rematch', W / 2, 478);
}
function drawPaused() {
  ctx.fillStyle = 'rgba(5,11,22,0.5)';
  ctx.fillRect(0, 0, W, H);
  ctx.textAlign = 'center';
  ctx.fillStyle = '#fff'; ctx.font = '800 48px Georgia, serif';
  ctx.fillText('Paused', W / 2, 350);
  ctx.font = '600 18px system-ui, sans-serif';
  ctx.fillStyle = 'rgba(225,238,250,0.95)';
  ctx.fillText('P resume · R restart match · M mute', W / 2, 392);
}

// ---------- main render ----------
function render() {
  ctx.drawImage(backdrop, 0, 0);
  drawLanternGlow();
  drawTrailsAndParticles();
  drawAimPreview();
  const counting = G.screen === 'endScore' ? G.counting : scoreState(G.stones).counting;
  for (const s of liveStones()) drawStone(s, counting.includes(s));
  if (G.sweeping && G.active && G.active.moving) {
    const s = G.active, sp = Math.max(1, Math.hypot(s.vx, s.vy));
    drawBroom(s.x + (s.vx / sp) * 36, s.y + (s.vy / sp) * 36, Math.atan2(s.vy, s.vx), s.team);
  }
  drawScorebug();
  drawHistory();
  drawPowerAndCurl();
  drawBanner();
  drawBottomBar();
  if (G.screen === 'title') drawTitle();
  else if (G.screen === 'endScore') drawEndScore();
  else if (G.screen === 'matchEnd') drawMatchEnd();
  if (G.paused && G.screen === 'play') drawPaused();
}

// ---------- screenshot staging: deterministic composed scenes ----------
// ?shot=cover|aim|sweep|score renders one frozen, real frame of the game:
// both teams' stones on the sheet, a brush trail, end + hammer + score up.
function stageStone(team, x, y, rot) {
  const s = newStone(team, x, y); s.rot = rot || 0; G.stones.push(s); return s;
}
function stageCommon() {
  G.screen = 'play'; G.end = 3; G.score = [4, 3]; G.hammer = 0;
  G.endScores = [[2, 0], [0, 2], [2, 1]];
  G.thrown = [4, 4]; G.turn = 0; G.frozen = true; G.bannerT = 0;
  stageStone(0, HOUSE_X - 26, CY - 30, 0.7);       // Ember shot stone
  stageStone(1, HOUSE_X + 58, CY + 44, 2.1);       // Frost counting challenger
  stageStone(0, HOUSE_X + 96, CY - 84, 1.3);
  stageStone(1, HOUSE_X - 118, CY + 96, 4.0);
  stageStone(1, HOUSE_X - 196, CY - 58, 2.8);      // Frost guard
  stageStone(0, HOUSE_X - 238, CY + 128, 5.2);
}
function stageShot(name) {
  paintBackdrop();
  if (name === 'cover' || name === 'sweep') {
    stageCommon();
    // Ember stone mid-slide with the broom down and a swept trail behind it.
    const s = stageStone(0, name === 'cover' ? 636 : 742, CY + 46, 1.9);
    s.vx = 210; s.vy = -26; s.spin = -1; s.moving = true;
    G.active = s; G.phase = 'slide'; G.sweeping = true; G.thrown = [5, 4];
    for (let i = 0; i < 34; i++) {
      const f = i / 34;
      G.trails.push({ x: s.x + 40 - f * 330, y: s.y - 4 + Math.sin(f * 9) * 13 + f * 26, life: 1 - f * 0.75, a: -0.1 });
    }
    for (let i = 0; i < 46; i++) {
      G.particles.push({ x: s.x + 36 + (rnd() - 0.5) * 90, y: s.y + (rnd() - 0.5) * 70, vx: 0, vy: 0, life: 0.4 + rnd() * 0.5, r: 1.4 + rnd() * 2.6, kind: 'spray' });
    }
    banner(name === 'cover' ? 'SWEEP! SWEEP!' : 'Hard! Carry it home', 'Ember counting 1 — Frost guard on the front');
    G.bannerT = 3.4; G.bannerAge = 1;
    G.history = ['FRO · Guard up', 'EMB · Drawn in', 'FRO · Hit and stay'];
  } else if (name === 'aim') {
    stageCommon();
    G.phase = 'charge'; G.power = 0.58; G.aimAngle = -0.072; G.curl = 1; G.thrown = [4, 5];
    banner('Takeout weight?', 'Preview bends with the out-turn — release to throw');
    G.bannerT = 3.4; G.bannerAge = 1;
  } else if (name === 'score') {
    stageCommon();
    G.thrown = [6, 6];
    stageStone(0, HOUSE_X + 18, CY + 66, 3.3);
    stageStone(1, HOUSE_X - 70, CY - 108, 0.4);
    G.end = 3;
    finishEnd(); // real scoring path fills the scoreboard + counting highlights
    G.score = [5, 3]; G.endScores = [[2, 0], [0, 2], [3, 1]];
    G.lastEndResult = { pts: [3, 1], team: 0 };
    G.bannerT = 0;
  } else if (name === 'title') {
    stageCommon(); G.screen = 'title'; G.bannerT = 0;
  }
  render();
}

// ---------- headless self-test (?test=1) ----------
function runTests() {
  const out = [];
  const check = (name, ok, detail) => out.push((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : ''));
  // 1. Draw weight stops near the button.
  const drawSpeed = Math.sqrt(2 * FRICTION * (HOUSE_X - HACK_X));
  const r1 = simulate([], 0, 0.035, drawSpeed, 1, 0);
  check('draw stops in house', !r1.thrown.dead && dist(r1.thrown, BUTTON) < RINGS[1],
    'rest dist to button ' + Math.round(dist(r1.thrown, BUTTON)) + 'px');
  // 2. Curl bends the stone sideways, sign follows spin.
  const rL = simulate([], 0, 0, drawSpeed, -1, 0).thrown;
  const rR = simulate([], 0, 0, drawSpeed, 1, 0).thrown;
  check('curl bends both ways', rL.y < CY - 25 && rR.y > CY + 25,
    'in-turn y ' + Math.round(rL.y) + ', out-turn y ' + Math.round(rR.y));
  // 3. Sweeping carries the same throw farther.
  const plain = simulate([], 0, 0, drawSpeed - 40, 1, 0).thrown;
  const swept = simulate([], 0, 0, drawSpeed - 40, 1, 9999).thrown;
  check('sweep extends carry', swept.x > plain.x + 60,
    'plain x ' + Math.round(plain.x) + ', swept x ' + Math.round(swept.x));
  // 4. Collision: a takeout removes the target from the house.
  const target = newStone(1, HOUSE_X, CY);
  const r4 = simulate([target], 0, 0.02, 720, 1, 0);
  const targetAfter = r4.stones.find(s => s.team === 1);
  check('takeout clears target', targetAfter.dead || dist(targetAfter, BUTTON) > RINGS[0],
    'target ' + (targetAfter.dead ? 'removed' : Math.round(dist(targetAfter, BUTTON)) + 'px from button'));
  // 5. Hog rule: a feather throw that stops short is removed.
  const r5 = simulate([], 0, 0, 300, 1, 0);
  check('hogged stone removed', r5.thrown.dead === true, 'rest x ' + Math.round(r5.thrown.x));
  // 6. Scoring counts only stones beating the opponent's best.
  const sheet = [newStone(0, HOUSE_X + 10, CY), newStone(0, HOUSE_X + 40, CY),
    newStone(1, HOUSE_X + 70, CY), newStone(0, HOUSE_X + 120, CY)];
  const st = scoreState(sheet);
  check('scoring counts 2', st.team === 0 && st.count === 2, 'team ' + st.team + ' count ' + st.count);
  // 7. AI finds a legal, sensible shot against a counting stone.
  G.stones = [newStone(0, HOUSE_X - 14, CY + 10), newStone(1, HOUSE_X + 90, CY - 70)];
  G.difficulty = 2;
  const plan = aiChooseShot(1);
  const r7 = simulate(G.stones, 1, plan.angle, plan.speed, plan.curl, 240);
  check('AI answers shot stone', evaluate(r7.stones, 1) > evaluate(G.stones, 1),
    'eval ' + Math.round(evaluate(G.stones, 1)) + ' -> ' + Math.round(evaluate(r7.stones, 1)));
  // 8. A full end through the real flow reaches the score screen.
  startMatch();
  let guard = 0;
  while (G.screen === 'play' && guard++ < 40) {
    const team = G.turn;
    shotBefore = scoreState(G.stones);
    const p = team === 1 ? aiChooseShot(1) : { angle: 0.03, speed: drawSpeed, curl: 1 };
    throwStone(team, p.angle, p.speed, p.curl);
    let t = 0;
    while (G.stones.some(s => s.moving) && t++ < 4000) stepPhysics(G.stones, 1 / 240, null);
    finishSlide();
  }
  check('full end completes', G.screen === 'endScore' && G.endScores.length === 1,
    'end score ' + JSON.stringify(G.endScores[0]) + ', match ' + G.score.join('-'));
  const fails = out.filter(l => l.startsWith('FAIL')).length;
  const summary = 'EMBER-ICE TEST ' + (fails ? 'FAIL (' + fails + ')' : 'ALL PASS') + '\n' + out.join('\n');
  console.log(summary);
  document.title = fails ? 'TEST FAIL' : 'TEST PASS';
  const pre = document.createElement('pre');
  pre.id = 'test-output'; pre.textContent = summary;
  pre.style.cssText = 'position:fixed;inset:auto 12px 12px auto;z-index:9;background:#0a1626;color:#cfe8ff;padding:14px 18px;font:14px monospace;border-radius:12px;white-space:pre-wrap';
  document.body.appendChild(pre);
  return fails === 0;
}

// ---------- boot & main loop ----------
paintBackdrop();
if (SHOT) {
  stageShot(SHOT);
  window.__shotReady = true;
} else if (TEST) {
  stageCommon(); G.screen = 'play'; render();
  window.__testPass = runTests();
  render();
} else {
  stageCommon();          // a dressed sheet behind the title panel
  G.screen = 'title'; G.frozen = false; G.bannerT = 0;
  let last = performance.now();
  const frame = now => {
    const dt = Math.min(0.05, (now - last) / 1000);
    last = now;
    update(dt);
    render();
    requestAnimationFrame(frame);
  };
  requestAnimationFrame(frame);
}
