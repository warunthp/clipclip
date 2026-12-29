// Music analysis: onset envelope, tempo, beat tracking, bar phase, best-section
// suggestion and slot (cut) timing. Pure functions, no DOM, so they run in Node tests.

const FRAME = 1024;
const HOP = 512;
const TARGET_RATE = 22050;

export function mixToMono(channels) {
  if (channels.length === 1) return channels[0];
  const out = new Float32Array(channels[0].length);
  for (const ch of channels) for (let i = 0; i < out.length; i++) out[i] += ch[i];
  for (let i = 0; i < out.length; i++) out[i] /= channels.length;
  return out;
}

function downsample(x, factor) {
  if (factor <= 1) return x;
  const out = new Float32Array(Math.floor(x.length / factor));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let j = 0; j < factor; j++) s += x[i * factor + j];
    out[i] = s / factor;
  }
  return out;
}

function makeFFT(n) {
  const levels = Math.log2(n);
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) {
    let r = 0;
    for (let b = 0; b < levels; b++) r = (r << 1) | ((i >>> b) & 1);
    rev[i] = r;
  }
  const cos = new Float64Array(n / 2);
  const sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) {
    cos[i] = Math.cos((2 * Math.PI * i) / n);
    sin[i] = Math.sin((2 * Math.PI * i) / n);
  }
  return function fft(re, im) {
    for (let i = 0; i < n; i++) {
      const j = rev[i];
      if (j > i) {
        [re[i], re[j]] = [re[j], re[i]];
        [im[i], im[j]] = [im[j], im[i]];
      }
    }
    for (let size = 2; size <= n; size *= 2) {
      const half = size / 2;
      const step = n / size;
      for (let i = 0; i < n; i += size) {
        for (let j = 0; j < half; j++) {
          const k = j * step;
          const tr = re[i + j + half] * cos[k] + im[i + j + half] * sin[k];
          const ti = -re[i + j + half] * sin[k] + im[i + j + half] * cos[k];
          re[i + j + half] = re[i + j] - tr;
          im[i + j + half] = im[i + j] - ti;
          re[i + j] += tr;
          im[i + j] += ti;
        }
      }
    }
  };
}

// Spectral-flux onset strength and RMS loudness, one value per hop.
export function onsetEnvelope(mono, sampleRate) {
  const factor = Math.max(1, Math.round(sampleRate / TARGET_RATE));
  const x = downsample(mono, factor);
  const sr = sampleRate / factor;
  const frames = Math.max(0, Math.floor((x.length - FRAME) / HOP) + 1);
  const win = new Float64Array(FRAME);
  for (let i = 0; i < FRAME; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / FRAME);
  const fft = makeFFT(FRAME);
  const re = new Float64Array(FRAME);
  const im = new Float64Array(FRAME);
  const prev = new Float64Array(FRAME / 2);
  const onset = new Float32Array(frames);
  const rms = new Float32Array(frames);
  for (let f = 0; f < frames; f++) {
    const off = f * HOP;
    let energy = 0;
    for (let i = 0; i < FRAME; i++) {
      const v = x[off + i];
      energy += v * v;
      re[i] = v * win[i];
      im[i] = 0;
    }
    rms[f] = Math.sqrt(energy / FRAME);
    fft(re, im);
    let flux = 0;
    for (let k = 1; k < FRAME / 2; k++) {
      const mag = Math.log1p(100 * Math.hypot(re[k], im[k]));
      const d = mag - prev[k];
      if (d > 0) flux += d;
      prev[k] = mag;
    }
    onset[f] = f === 0 ? 0 : flux;
  }
  return { onset, rms, frameRate: sr / HOP, frameOffset: FRAME / 2 / sr };
}

// Onset minus its local mean, floored at zero, scaled to unit std.
function normalizeOnset(onset, frameRate) {
  const n = onset.length;
  const half = Math.max(1, Math.round(frameRate * 0.25));
  const prefix = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) prefix[i + 1] = prefix[i] + onset[i];
  const env = new Float32Array(n);
  let sq = 0;
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - half);
    const b = Math.min(n, i + half + 1);
    const v = Math.max(0, onset[i] - (prefix[b] - prefix[a]) / (b - a));
    env[i] = v;
    sq += v * v;
  }
  const std = Math.sqrt(sq / Math.max(1, n)) || 1;
  for (let i = 0; i < n; i++) env[i] /= std;
  return env;
}

// Tempo from the autocorrelation of the onset envelope, with a prior around 120 BPM.
export function estimateTempo(env, frameRate, { minBpm = 65, maxBpm = 190 } = {}) {
  const n = env.length;
  const minLag = Math.max(1, Math.floor((60 * frameRate) / maxBpm));
  const maxLag = Math.min(n - 1, Math.ceil((60 * frameRate) / minBpm));
  if (maxLag <= minLag) return null;
  const ac = new Float64Array(maxLag + 2);
  for (let lag = minLag - 1; lag <= maxLag + 1; lag++) {
    if (lag < 1 || lag >= n) continue;
    let s = 0;
    for (let i = 0; i + lag < n; i++) s += env[i] * env[i + lag];
    ac[lag] = s / (n - lag);
  }
  let best = -1;
  let bestScore = -Infinity;
  for (let lag = minLag; lag <= maxLag; lag++) {
    const bpm = (60 * frameRate) / lag;
    const prior = Math.exp(-0.5 * (Math.log2(bpm / 120) / 0.9) ** 2);
    const score = ac[lag] * prior;
    if (score > bestScore) {
      bestScore = score;
      best = lag;
    }
  }
  if (best < 0 || ac[best] <= 0) return null;
  const a = ac[best - 1];
  const b = ac[best];
  const c = ac[best + 1];
  const denom = a - 2 * b + c;
  const lag = denom !== 0 ? best + (0.5 * (a - c)) / denom : best;
  return { lag, bpm: (60 * frameRate) / lag };
}

// Dynamic-programming beat tracker (Ellis 2007): beats that follow the
// onsets while keeping close to the estimated period. Returns frame indices.
function trackBeats(env, period, tightness = 100) {
  const n = env.length;
  const score = new Float64Array(n);
  const back = new Int32Array(n).fill(-1);
  const lo = Math.round(period / 2);
  const hi = Math.round(period * 2);
  for (let i = 0; i < n; i++) {
    let bestPrev = -1;
    let bestVal = -Infinity;
    for (let p = i - hi; p <= i - lo; p++) {
      if (p < 0) continue;
      const v = score[p] - tightness * Math.log((i - p) / period) ** 2;
      if (v > bestVal) {
        bestVal = v;
        bestPrev = p;
      }
    }
    score[i] = env[i] + (bestPrev >= 0 ? bestVal : 0);
    back[i] = bestPrev;
  }
  let end = n - 1;
  let endVal = -Infinity;
  for (let i = Math.max(0, n - Math.ceil(period)); i < n; i++) {
    if (score[i] > endVal) {
      endVal = score[i];
      end = i;
    }
  }
  const frames = [];
  for (let i = end; i >= 0; i = back[i]) frames.push(i);
  return frames.reverse();
}

// Which beat (0-3) starts a 4/4 bar: the phase whose beats carry the most onset.
function estimateBarPhase(beatFrames, env) {
  const sums = [0, 0, 0, 0];
  beatFrames.forEach((f, i) => {
    sums[i % 4] += env[f] ?? 0;
  });
  return sums.indexOf(Math.max(...sums));
}

// Full analysis of decoded audio channels.
export function analyzeMusic(channels, sampleRate) {
  const duration = channels[0].length / sampleRate;
  const mono = mixToMono(channels);
  const { onset, rms, frameRate, frameOffset } = onsetEnvelope(mono, sampleRate);
  const env = normalizeOnset(onset, frameRate);
  const tempo = estimateTempo(env, frameRate);
  let beats;
  let barPhase = 0;
  let bpm = null;
  if (tempo) {
    const frames = trackBeats(env, tempo.lag);
    beats = frames.map((f) => f / frameRate + frameOffset);
    barPhase = estimateBarPhase(frames, env);
    bpm = tempo.bpm;
  }
  if (!beats || beats.length < 8) {
    // No clear pulse: fall back to a steady 120 BPM grid so timing still works.
    beats = [];
    for (let t = 0; t < duration; t += 0.5) beats.push(t);
    barPhase = 0;
    bpm = null;
  }
  return { duration, bpm, beats, barPhase, rms, frameRate };
}

function mod(a, n) {
  return ((a % n) + n) % n;
}

// Index of the beat nearest to time t.
export function nearestBeatIndex(beats, t) {
  let lo = 0;
  let hi = beats.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (beats[mid] < t) lo = mid + 1;
    else hi = mid;
  }
  if (lo > 0 && Math.abs(beats[lo - 1] - t) <= Math.abs(beats[lo] - t)) return lo - 1;
  return lo;
}

// End time for a section that starts at `start` and should last about
// `length` seconds, never more than `maxLength`: lands on the last beat that fits.
export function sectionEnd(beats, start, length, maxLength, songDuration) {
  const limit = Math.min(start + Math.min(length, maxLength), songDuration);
  // A beat a hair past the wanted length still counts, never past the hard limit.
  const reach = Math.min(limit + 0.12, start + maxLength, songDuration);
  let end = null;
  for (const b of beats) {
    if (b > reach + 1e-6) break;
    if (b > start + 1) end = b;
  }
  // No beat close enough to the target length: use the exact target.
  if (end == null || limit - end > 1.5) end = limit;
  return end;
}

function meanRange(arr, rate, t0, t1) {
  const a = Math.max(0, Math.floor(t0 * rate));
  const b = Math.min(arr.length, Math.ceil(t1 * rate));
  if (b <= a) return 0;
  let s = 0;
  for (let i = a; i < b; i++) s += arr[i];
  return s / (b - a);
}

// Suggest the loudest bar-aligned section of about `length` seconds
// (the chorus, usually). Returns { start, end }.
export function suggestSection(analysis, length, maxLength) {
  const { beats, barPhase, rms, frameRate, duration } = analysis;
  const want = Math.min(length, maxLength, duration);
  let best = null;
  for (let i = 0; i < beats.length; i++) {
    if (mod(i - barPhase, 4) !== 0) continue;
    const start = beats[i];
    if (start + want > duration + 1e-6) break;
    const end = sectionEnd(beats, start, want, maxLength, duration);
    const loud = meanRange(rms, frameRate, start, end);
    // Reward starting where the song gets louder (a chorus or drop coming in),
    // and slightly prefer earlier sections so ties pick the first chorus.
    const bar = 4 * ((beats[i + 4] ?? start + 2) - start);
    const rise = Math.max(0, meanRange(rms, frameRate, start, start + bar) - meanRange(rms, frameRate, start - bar, start));
    const score = (loud + 0.5 * rise) * (1 - 0.05 * (start / duration));
    if (!best || score > best.score) best = { start, end, score };
  }
  if (!best) {
    const start = 0;
    return { start, end: sectionEnd(beats, start, want, maxLength, duration) };
  }
  return { start: best.start, end: best.end };
}

// The cut density whose slot length is closest to `targetSeconds`.
export function suggestCutEvery(analysis, targetSeconds = 2) {
  const { beats } = analysis;
  const period = beats.length > 1 ? (beats[beats.length - 1] - beats[0]) / (beats.length - 1) : 0.5;
  let best = 1;
  for (const k of [1, 2, 4, 8]) {
    if (Math.abs(k * period - targetSeconds) < Math.abs(best * period - targetSeconds)) best = k;
  }
  return best;
}

// Slots for a theme. Every slot has a `kind` ('black', 'top', 'bottom', 'middle'
// or 'full') and `playEnd`: when its clip stops being visible. Strips stay on
// screen until the intro ends, so their clips play longer than their cut.
export function buildSlots(analysis, start, end, every, intro = null) {
  const full = (slots) => slots.map((s) => ({ ...s, kind: 'full', playEnd: s.end }));
  if (intro !== 'stack') return full(computeSlots(analysis, start, end, every));

  const { beats } = analysis;
  const i = beats.findIndex((b) => b >= start - 0.02);
  if (i < 0) return full(computeSlots(analysis, start, end, every));
  const period = (beats[Math.min(i + 4, beats.length - 1)] - beats[i]) / Math.max(1, Math.min(4, beats.length - 1 - i));
  const step = period < 0.35 ? 2 : 1; // keep each intro step at least ~0.35s
  // Start between beats ("from the beginning"): the black opening runs to the first beat.
  const base = beats[i] > start + 0.05 ? i - step : i;
  const edges = [start];
  for (let k = 1; k <= 4; k++) edges.push(beats[base + k * step]);
  const introEnd = edges[4];
  if (edges.some((e) => e == null) || introEnd > end - 0.5) return full(computeSlots(analysis, start, end, every));

  const kinds = ['black', 'top', 'bottom', 'middle'];
  const intro_ = kinds.map((kind, k) => ({
    start: edges[k],
    end: edges[k + 1],
    kind,
    playEnd: kind === 'black' ? edges[1] : introEnd,
  }));
  return intro_.concat(full(computeSlots(analysis, introEnd, end, every)));
}

// Slots between start and end, cut on every `every`-th beat counted from the bar start.
export function computeSlots(analysis, start, end, every, minSlot = 0.35) {
  const { beats, barPhase } = analysis;
  const edges = [start];
  beats.forEach((b, i) => {
    if (b > start + minSlot && b < end - minSlot && mod(i - barPhase, every) === 0) edges.push(b);
  });
  edges.push(end);
  return edges.slice(0, -1).map((t, i) => ({ start: t, end: edges[i + 1] }));
}
