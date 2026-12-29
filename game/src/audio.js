// Ember & Ice sound: every noise is synthesized with WebAudio — no audio files,
// no network. A low filtered-noise rumble follows the sliding stone, collisions
// clack, sweeping swishes, and scoring gets a soft two-note chime.
let ctx = null;
let master = null;
let rumbleGain = null;
let rumbleFilter = null;
let sweepGain = null;
let muted = false;

function ensure() {
  if (ctx) { if (ctx.state === 'suspended') ctx.resume(); return true; }
  const AC = window.AudioContext || window.webkitAudioContext;
  if (!AC) return false;
  ctx = new AC();
  master = ctx.createGain();
  master.gain.value = muted ? 0 : 0.9;
  master.connect(ctx.destination);
  // Looping noise bed shared by the stone rumble and the broom swish.
  const len = ctx.sampleRate * 2;
  const buf = ctx.createBuffer(1, len, ctx.sampleRate);
  const data = buf.getChannelData(0);
  let last = 0;
  for (let i = 0; i < len; i++) { // pinkish noise: integrate white noise lightly
    const white = Math.random() * 2 - 1;
    last = last * 0.92 + white * 0.08;
    data[i] = last * 3.2;
  }
  const mkLoop = (type, freq, q) => {
    const src = ctx.createBufferSource();
    src.buffer = buf; src.loop = true;
    const filter = ctx.createBiquadFilter();
    filter.type = type; filter.frequency.value = freq; filter.Q.value = q;
    const gain = ctx.createGain(); gain.gain.value = 0;
    src.connect(filter); filter.connect(gain); gain.connect(master);
    src.start();
    return { filter, gain };
  };
  const rumble = mkLoop('lowpass', 220, 0.6);
  rumbleGain = rumble.gain; rumbleFilter = rumble.filter;
  const sweep = mkLoop('bandpass', 2400, 0.8);
  sweepGain = sweep.gain;
  return true;
}

export function unlockAudio() { ensure(); }
export function toggleMute() {
  muted = !muted;
  if (master) master.gain.value = muted ? 0 : 0.9;
  return muted;
}
export function isMuted() { return muted; }

// Called every frame while a stone slides: speed 0..900 px/s.
export function setSlide(speed, sweeping) {
  if (!ctx) return;
  const t = ctx.currentTime;
  const level = Math.min(0.5, speed / 1400);
  rumbleGain.gain.setTargetAtTime(level, t, 0.08);
  rumbleFilter.frequency.setTargetAtTime(140 + speed * 0.55, t, 0.1);
  sweepGain.gain.setTargetAtTime(sweeping ? 0.16 : 0, t, 0.05);
}
export function stopSlide() {
  if (!ctx) return;
  const t = ctx.currentTime;
  rumbleGain.gain.setTargetAtTime(0, t, 0.1);
  sweepGain.gain.setTargetAtTime(0, t, 0.05);
}

function blip(freq, dur, type, vol, slideTo) {
  if (!ensure()) return;
  const t = ctx.currentTime;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type; osc.frequency.setValueAtTime(freq, t);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, t + dur);
  gain.gain.setValueAtTime(vol, t);
  gain.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  osc.connect(gain); gain.connect(master);
  osc.start(t); osc.stop(t + dur + 0.02);
}

// Granite on granite: a short bright knock whose pitch rises with impact.
export function clack(strength) {
  if (!ensure()) return;
  const s = Math.min(1, strength / 420);
  blip(1500 + s * 1400, 0.09, 'triangle', 0.12 + s * 0.3, 700);
  blip(340 + s * 260, 0.14, 'sine', 0.1 + s * 0.22, 160);
}
export function release() { blip(520, 0.16, 'sine', 0.08, 880); }
export function uiClick() { blip(760, 0.06, 'triangle', 0.07, 980); }
export function scoreChime(big) {
  blip(659, 0.35, 'sine', 0.14);
  setTimeout(() => blip(988, 0.5, 'sine', 0.14), 140);
  if (big) setTimeout(() => blip(1319, 0.7, 'sine', 0.12), 300);
}
export function sadTone() { blip(392, 0.4, 'sine', 0.1, 311); }
