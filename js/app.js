import { PLATFORMS, getPlatform, maxSectionLength } from './platforms.js';
import { analyzeMusic, buildSlots, nearestBeatIndex, sectionEnd, suggestCutEvery, suggestSection } from './beat.js';
import { WaveformView, computePeaks } from './waveform.js';
import { Composer, canRecord, drawCover } from './renderer.js';
import { FONTS, SLOT_LABELS, THEMES, TITLE_DEFAULTS, drawTitle, getTheme, hasTitle } from './themes.js';

const $ = (id) => document.getElementById(id);

const LENGTH_CHIPS = [15, 30, 45, 60, 90];
const CUT_OPTIONS = [
  { every: 1, label: 'Every beat' },
  { every: 2, label: '2 beats' },
  { every: 4, label: '1 bar' },
  { every: 8, label: '2 bars' },
];

const state = {
  step: 1,
  platformId: 'ig-reels',
  themeId: 'simple',
  title: { line1: '', line2: '', script: '', ...TITLE_DEFAULTS },
  titleTarget: 'lines', // which text the font and size controls change
  music: null, // { name, buffer, analysis, peaks }
  length: 30,
  section: { start: 0, end: 0 },
  cutEvery: 2,
  slots: [], // [{ start, end }] in song time, fixed once step 2 opens
  assigned: [], // per slot: { clipId, offset } | null
  clips: new Map(), // id -> { id, name, url, duration, thumb }
  quality: 1,
  sheetSlot: null,
};

let audioCtx = null;
let listening = null;
let composer = null;
let lastExport = null;
let nextClipId = 1;

function getAudioCtx() {
  audioCtx ??= new (window.AudioContext || window.webkitAudioContext)();
  return audioCtx;
}

function fmt(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

const secs = (t) => `${t.toFixed(1)}s`;
const platform = () => getPlatform(state.platformId);
const theme = () => getTheme(state.themeId);
const needsClip = (slot) => slot.kind !== 'black';
const isFilled = (i) => !needsClip(state.slots[i]) || Boolean(state.assigned[i]);
const openSlots = () => state.slots.filter(needsClip).length;
// Slot number as the user sees it: counts only slots that take a clip.
const slotNumber = (i) => state.slots.slice(0, i + 1).filter(needsClip).length;
const filledCount = () => state.slots.filter((s, i) => needsClip(s) && state.assigned[i]).length;
const sectionLength = () => state.section.end - state.section.start;
const maxLen = () => maxSectionLength(platform(), state.music.analysis.duration);

// ---------- navigation ----------

function go(step) {
  stopListening();
  stopComposer();
  state.step = step;
  for (const n of [1, 2, 3]) $(`step-${n}`).hidden = n !== step;
  renderSteps();
  if (step === 2) renderSlots();
  if (step === 3) renderExport();
  window.scrollTo(0, 0);
}

function renderSteps() {
  const filled = state.slots.length > 0 && state.slots.every((_, i) => isFilled(i));
  document.querySelectorAll('.step').forEach((b) => {
    const n = Number(b.dataset.step);
    if (n === state.step) b.setAttribute('aria-current', 'step');
    else b.removeAttribute('aria-current');
    b.disabled = (n === 2 && !state.slots.length) || (n === 3 && !filled);
  });
}

document.querySelectorAll('.step').forEach((b) =>
  b.addEventListener('click', () => {
    const n = Number(b.dataset.step);
    if (n === 2 && state.step === 1 && state.music) return lockTiming();
    go(n);
  }),
);

// ---------- step 1: platform + music ----------

function renderPlatforms() {
  const box = $('platforms');
  box.replaceChildren(
    ...PLATFORMS.map((p) => {
      const b = document.createElement('button');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-pressed', String(p.id === state.platformId));
      b.innerHTML = `${p.name}<small>${p.ratio} · ${p.maxMusic ? `music ≤ ${p.maxMusic}s` : 'no music limit'}</small>`;
      b.addEventListener('click', () => {
        state.platformId = p.id;
        renderPlatforms();
        if (state.music) placeSection(state.section.start, { snap: false });
      });
      return b;
    }),
  );
}

function renderThemes() {
  $('themes').replaceChildren(
    ...THEMES.map((t) => {
      const b = document.createElement('button');
      b.setAttribute('role', 'radio');
      b.setAttribute('aria-pressed', String(t.id === state.themeId));
      b.textContent = t.name;
      b.addEventListener('click', () => {
        state.themeId = t.id;
        renderThemes();
        if (state.music) renderMusic();
      });
      return b;
    }),
  );
  $('theme-note').textContent = theme().description;
}

$('pick-music').addEventListener('click', () => $('music-input').click());
$('change-music').addEventListener('click', () => $('music-input').click());

$('music-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file) return;
  stopListening();
  $('music-empty').hidden = true;
  $('music-panel').hidden = true;
  $('music-busy').hidden = false;
  try {
    const ctx = getAudioCtx();
    const buffer = await ctx.decodeAudioData(await file.arrayBuffer());
    await new Promise((r) => setTimeout(r, 30)); // let "Finding the beat…" paint
    const channels = [];
    for (let c = 0; c < buffer.numberOfChannels; c++) channels.push(buffer.getChannelData(c));
    const analysis = analyzeMusic(channels, buffer.sampleRate);
    state.music = { name: file.name.replace(/\.[^.]+$/, ''), buffer, analysis, peaks: computePeaks(buffer) };
    state.slots = [];
    state.length = Math.min(30, Math.floor(maxLen()));
    state.cutEvery = suggestCutEvery(analysis, 2);
    applySuggestion();
    $('music-panel').hidden = false;
  } catch (err) {
    console.error(err);
    alert("Couldn't read that file. Try an mp3, m4a or wav that isn't copy-protected.");
    $('music-empty').hidden = !!state.music;
    $('music-panel').hidden = !state.music;
  } finally {
    $('music-busy').hidden = true;
    renderSteps();
  }
});

const wave = new WaveformView($('wave'), {
  onMove: (start, final) => placeSection(start, { snap: final }),
});

function applySuggestion() {
  const a = state.music.analysis;
  const s = suggestSection(a, state.length, maxLen());
  state.section = s;
  $('suggest-note').textContent = `✨ Suggested the strongest part of the song, starting at ${fmt(s.start)}.`;
  renderMusic();
}

// Moves the section to `rawStart`, keeping the chosen length and platform limit.
function placeSection(rawStart, { snap = true } = {}) {
  const a = state.music.analysis;
  const len = Math.min(state.length, maxLen());
  let start = Math.max(0, Math.min(rawStart, a.duration - len));
  if (snap && start > 0) {
    let i = nearestBeatIndex(a.beats, start);
    if (a.beats[i] + len > a.duration && i > 0) i--;
    start = Math.max(0, a.beats[i]);
  }
  state.section = { start, end: sectionEnd(a.beats, start, len, maxLen(), a.duration) };
  $('suggest-note').textContent = '';
  renderMusic();
}

function currentSlots() {
  return buildSlots(state.music.analysis, state.section.start, state.section.end, state.cutEvery, theme().intro);
}

function renderMusic() {
  const { analysis, name, peaks } = state.music;
  const max = maxLen();
  $('song-name').textContent = name;
  $('song-meta').textContent = `${fmt(analysis.duration)} · ${analysis.bpm ? `${Math.round(analysis.bpm)} BPM` : 'no clear beat, cutting every 0.5s grid'}`;
  $('sec-start').textContent = fmt(state.section.start);
  $('sec-len').textContent = secs(sectionLength());
  $('sec-end').textContent = fmt(state.section.end);
  const p = platform();
  $('limit-note').textContent = p.maxMusic
    ? `${p.name} allows up to ${p.maxMusic}s of music. The music always ends on a beat, under the limit.`
    : `${p.name} has no music length limit.`;

  const range = $('len-range');
  range.max = String(Math.max(5, Math.floor(max)));
  range.value = String(Math.min(state.length, max));

  const chips = LENGTH_CHIPS.filter((n) => n < max).concat([Math.floor(max)]);
  $('len-chips').replaceChildren(
    ...[...new Set(chips)].map((n) => {
      const b = document.createElement('button');
      const isMax = n === Math.floor(max);
      b.textContent = isMax ? `Max ${n}s` : `${n}s`;
      b.setAttribute('aria-pressed', String(Math.min(state.length, max) >= n && Math.min(state.length, max) < n + 1));
      b.addEventListener('click', () => setLength(isMax ? max : n));
      return b;
    }),
  );

  $('cut-chips').replaceChildren(
    ...CUT_OPTIONS.map((o) => {
      const b = document.createElement('button');
      b.textContent = o.label;
      b.setAttribute('aria-pressed', String(o.every === state.cutEvery));
      b.addEventListener('click', () => {
        state.cutEvery = o.every;
        renderMusic();
      });
      return b;
    }),
  );

  const slots = currentSlots();
  const clipSlots = slots.filter(needsClip);
  const full = slots.filter((s) => s.kind === 'full');
  const avg = full.reduce((n, s) => n + s.end - s.start, 0) / Math.max(1, full.length);
  $('slot-summary').textContent = `${clipSlots.length} clips to fill${clipSlots.length > full.length ? ` (${clipSlots.length - full.length} in the opening strips)` : ''}, full-screen cuts about ${secs(avg)} each.`;
  wave.set({ peaks, duration: analysis.duration, section: state.section, cuts: slots.slice(1).map((s) => s.start) });
}

function setLength(n) {
  state.length = n;
  placeSection(state.section.start, { snap: false });
}

$('len-range').addEventListener('input', (e) => setLength(Number(e.target.value)));
$('suggest').addEventListener('click', applySuggestion);
$('from-start').addEventListener('click', () => placeSection(0, { snap: false }));

$('listen').addEventListener('click', () => {
  if (listening) return stopListening();
  const ctx = getAudioCtx();
  ctx.resume();
  const src = ctx.createBufferSource();
  src.buffer = state.music.buffer;
  src.connect(ctx.destination);
  const { start, end } = state.section;
  const t0 = ctx.currentTime + 0.05;
  src.start(t0, start, end - start);
  listening = { src, raf: 0 };
  src.onended = () => stopListening();
  $('listen').textContent = '■ Stop';
  const tick = () => {
    if (!listening) return;
    wave.setPlayhead(start + Math.max(0, ctx.currentTime - t0));
    listening.raf = requestAnimationFrame(tick);
  };
  tick();
});

function stopListening() {
  if (!listening) return;
  const l = listening;
  listening = null;
  cancelAnimationFrame(l.raf);
  try {
    l.src.stop();
  } catch {}
  $('listen').textContent = '▶ Listen';
  wave.setPlayhead(null);
}

$('to-clips').addEventListener('click', lockTiming);

// Fixes the slot timing. Clips already placed stay in the same order.
function lockTiming() {
  const slots = currentSlots();
  // Clips already placed keep their order among the slots that take a clip.
  const old = state.slots.map((s, i) => needsClip(s) && state.assigned[i]).filter((a) => a !== false);
  state.slots = slots;
  let k = 0;
  state.assigned = slots.map((s) => {
    if (!needsClip(s)) return null;
    const a = old[k++];
    if (!a) return null;
    const clip = state.clips.get(a.clipId);
    return { clipId: a.clipId, offset: clampOffset(a.offset, clip, s.playEnd - s.start) };
  });
  go(2);
}

// ---------- step 2: clips into slots ----------

function clampOffset(offset, clip, dur) {
  return Math.max(0, Math.min(offset, clip.duration - dur));
}

// Auto-trim: use the middle part of the clip, where phone clips are steadiest.
function autoOffset(clip, dur) {
  return Math.max(0, (clip.duration - dur) / 2);
}

// How long slot i's clip is on screen (strips stay up until the opening ends).
function slotDur(i) {
  return state.slots[i].playEnd - state.slots[i].start;
}

$('edit-music').addEventListener('click', () => go(1));
$('to-export').addEventListener('click', () => go(3));
$('add-clips').addEventListener('click', () => $('clips-input').click());

$('clips-input').addEventListener('change', async (e) => {
  const files = [...e.target.files];
  e.target.value = '';
  if (!files.length) return;
  $('add-clips').disabled = true;
  $('add-clips').textContent = 'Loading clips…';
  try {
    for (const file of files) {
      const clip = await importClip(file);
      if (!clip) continue;
      const i = state.slots.findIndex((s, j) => needsClip(s) && !state.assigned[j]);
      if (i >= 0) state.assigned[i] = { clipId: clip.id, offset: autoOffset(clip, slotDur(i)) };
      renderSlots();
    }
  } finally {
    $('add-clips').disabled = false;
    $('add-clips').textContent = '＋ Add clips from Photos';
  }
});

function loadVideo(url, preload = 'metadata') {
  const v = document.createElement('video');
  v.muted = true;
  v.playsInline = true;
  v.setAttribute('playsinline', '');
  v.preload = preload;
  v.src = url;
  return v;
}

function waitFor(el, event, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error(`${event} timed out`)), ms);
    el.addEventListener(event, () => (clearTimeout(t), resolve()), { once: true });
    el.addEventListener('error', () => (clearTimeout(t), reject(new Error('video error'))), { once: true });
  });
}

async function importClip(file) {
  const url = URL.createObjectURL(file);
  const v = loadVideo(url);
  try {
    await waitFor(v, 'loadedmetadata', 15000);
  } catch {
    URL.revokeObjectURL(url);
    alert(`Couldn't open ${file.name}.`);
    return null;
  }
  const clip = { id: nextClipId++, name: file.name, url, duration: v.duration, thumbs: new Map() };
  v.removeAttribute('src');
  v.load();
  state.clips.set(clip.id, clip);
  return clip;
}

// Small JPEG of the clip at time t; cached. Empty string if the browser won't give a frame.
const thumbQueue = [];
let thumbBusy = false;

function thumbAt(clip, t) {
  const key = t.toFixed(1);
  if (clip.thumbs.has(key)) return Promise.resolve(clip.thumbs.get(key));
  return new Promise((resolve) => {
    thumbQueue.push({ clip, t, key, resolve });
    pumpThumbs();
  });
}

async function pumpThumbs() {
  if (thumbBusy) return;
  thumbBusy = true;
  while (thumbQueue.length) {
    const { clip, t, key, resolve } = thumbQueue.shift();
    if (clip.thumbs.has(key)) {
      resolve(clip.thumbs.get(key));
      continue;
    }
    let data = '';
    const v = loadVideo(clip.url, 'auto');
    try {
      await waitFor(v, 'loadeddata', 8000);
      v.currentTime = Math.min(t + 0.05, Math.max(0, clip.duration - 0.05));
      await waitFor(v, 'seeked', 8000);
      const c = document.createElement('canvas');
      c.width = c.height = 144;
      drawCover(c.getContext('2d'), v, 144, 144);
      data = c.toDataURL('image/jpeg', 0.7);
    } catch {}
    v.removeAttribute('src');
    v.load();
    clip.thumbs.set(key, data);
    resolve(data);
  }
  thumbBusy = false;
}

function setThumb(el, clip, t) {
  thumbAt(clip, t).then((data) => {
    if (data) el.style.backgroundImage = `url("${data}")`;
  });
}

function renderSlots() {
  const p = platform();
  const filled = filledCount();
  const total = openSlots();
  $('clips-title').textContent = `${total} slots`;
  $('clips-meta').textContent = `${secs(state.section.end - state.section.start)} · ${p.name} · ${theme().name} · ${state.music?.name ?? ''}`;
  $('fill-progress').firstElementChild.style.width = `${(filled / Math.max(1, total)) * 100}%`;
  $('to-export').disabled = filled < total;
  $('to-export').textContent = filled < total ? `Fill ${total - filled} more slot${total - filled > 1 ? 's' : ''}` : 'Preview & export →';

  const base = state.section.start;
  $('slots').replaceChildren(
    ...state.slots.map((s, i) => {
      const li = document.createElement('li');
      const label = SLOT_LABELS[s.kind];
      if (!needsClip(s)) {
        li.className = 'slot fixed';
        li.innerHTML = `<div class="thumb"></div><div class="meta"><span class="t"></span> <span class="muted small">${fmt(s.start - base)}–${fmt(s.end - base)}</span><small>No clip needed</small></div>`;
        li.querySelector('.t').textContent = label;
        return li;
      }
      const a = state.assigned[i];
      const clip = a && state.clips.get(a.clipId);
      const dur = slotDur(i);
      const short = clip && clip.duration - a.offset < dur - 0.05;
      li.className = `slot${clip ? '' : ' empty'}${short ? ' short' : ''}`;
      li.innerHTML = `
        <div class="thumb">${clip ? '' : '＋'}</div>
        <div class="meta">
          <span class="t"></span> <span class="muted small">${fmt(s.start - base)}–${fmt(s.playEnd - base)}</span>
          <span class="d">${secs(dur)}</span>
          <small></small>
        </div>`;
      li.querySelector('.t').textContent = label ? `#${slotNumber(i)} ${label}` : `#${slotNumber(i)}`;
      li.querySelector('small').textContent = clip
        ? `${clip.name} · from ${fmt(a.offset)}${short ? ' · too short, last frame holds' : ''}`
        : 'Empty — tap to pick a clip';
      if (clip) {
        setThumb(li.querySelector('.thumb'), clip, a.offset);
        const rm = document.createElement('button');
        rm.className = 'remove';
        rm.setAttribute('aria-label', `Remove clip from slot ${slotNumber(i)}`);
        rm.textContent = '×';
        rm.addEventListener('click', (e) => {
          e.stopPropagation();
          state.assigned[i] = null;
          renderSlots();
        });
        li.append(rm);
      }
      li.addEventListener('click', () => openSheet(i));
      return li;
    }),
  );
  renderSteps();
}

// ---------- slot sheet ----------

function openSheet(i) {
  state.sheetSlot = i;
  $('sheet').hidden = false;
  $('sheet-backdrop').hidden = false;
  renderSheet();
}

function closeSheet() {
  const v = $('sheet-video');
  v.pause();
  v.removeAttribute('src');
  v.load();
  state.sheetSlot = null;
  $('sheet').hidden = true;
  $('sheet-backdrop').hidden = true;
  renderSlots();
}

$('sheet-close').addEventListener('click', closeSheet);
$('sheet-backdrop').addEventListener('click', closeSheet);

function renderSheet() {
  const i = state.sheetSlot;
  const dur = slotDur(i);
  const a = state.assigned[i];
  const clip = a && state.clips.get(a.clipId);
  $('sheet-title').textContent = `Slot ${slotNumber(i)}${SLOT_LABELS[state.slots[i].kind] ? ` · ${SLOT_LABELS[state.slots[i].kind]}` : ''} · ${secs(dur)}`;
  $('sheet-filled').hidden = !clip;
  $('sheet-remove').hidden = !clip;

  if (clip) {
    const v = $('sheet-video');
    if (v.dataset.url !== clip.url) {
      v.src = clip.url;
      v.dataset.url = clip.url;
    }
    const max = Math.max(0, clip.duration - dur);
    const r = $('offset-range');
    r.max = String(max);
    r.value = String(a.offset);
    r.disabled = max === 0;
    $('offset-label').textContent = `${fmt(a.offset)} to ${fmt(Math.min(clip.duration, a.offset + dur))}`;
    const short = clip.duration < dur - 0.05;
    $('sheet-warn').hidden = !short;
    $('sheet-warn').textContent = short
      ? `This clip is ${secs(clip.duration)}, shorter than the ${secs(dur)} slot. Its last frame holds until the next cut. Pick a longer clip if you can.`
      : '';
    seekSheetVideo();
  }

  const used = new Map();
  state.assigned.forEach((x) => x && used.set(x.clipId, (used.get(x.clipId) ?? 0) + 1));
  const lib = $('library');
  lib.replaceChildren(
    ...[...state.clips.values()].map((c) => {
      const b = document.createElement('button');
      b.setAttribute('aria-label', `Use ${c.name}`);
      b.setAttribute('aria-pressed', String(c.id === a?.clipId));
      b.innerHTML = `<span>${secs(c.duration)}${used.get(c.id) ? ` ·${used.get(c.id)}×` : ''}</span>`;
      setThumb(b, c, Math.min(c.duration / 2, 1));
      b.addEventListener('click', () => {
        state.assigned[i] = { clipId: c.id, offset: autoOffset(c, dur) };
        renderSheet();
      });
      return b;
    }),
  );
  if (!state.clips.size) lib.innerHTML = '<p class="muted small">No clips yet. Add some from Photos.</p>';
}

function seekSheetVideo() {
  const a = state.assigned[state.sheetSlot];
  const v = $('sheet-video');
  v.currentTime = a.offset;
  v.play().catch(() => {});
}

// Loop only the part of the clip this slot uses.
$('sheet-video').addEventListener('timeupdate', () => {
  const i = state.sheetSlot;
  const a = i != null && state.assigned[i];
  if (!a) return;
  const v = $('sheet-video');
  if (v.currentTime >= a.offset + slotDur(i) || v.currentTime < a.offset - 0.3) v.currentTime = a.offset;
});

$('offset-range').addEventListener('input', (e) => {
  const i = state.sheetSlot;
  const a = state.assigned[i];
  a.offset = Number(e.target.value);
  const clip = state.clips.get(a.clipId);
  $('offset-label').textContent = `${fmt(a.offset)} to ${fmt(Math.min(clip.duration, a.offset + slotDur(i)))}`;
  $('sheet-video').currentTime = a.offset;
});
$('offset-range').addEventListener('change', seekSheetVideo);

$('sheet-remove').addEventListener('click', () => {
  state.assigned[state.sheetSlot] = null;
  const v = $('sheet-video');
  v.pause();
  renderSheet();
});

$('sheet-add').addEventListener('click', () => $('slot-input').click());
$('slot-input').addEventListener('change', async (e) => {
  const file = e.target.files[0];
  e.target.value = '';
  if (!file || state.sheetSlot == null) return;
  const clip = await importClip(file);
  if (!clip) return;
  state.assigned[state.sheetSlot] = { clipId: clip.id, offset: autoOffset(clip, slotDur(state.sheetSlot)) };
  renderSheet();
});

// ---------- step 3: preview + export ----------

function renderExport() {
  const len = state.section.end - state.section.start;
  const sel = $('out-platform');
  sel.replaceChildren(
    ...PLATFORMS.map((p) => {
      const o = document.createElement('option');
      o.value = p.id;
      const fits = maxSectionLength(p, Infinity) + 1e-6 >= len;
      o.disabled = !fits;
      o.textContent = `${p.name} · ${p.width}×${p.height}${fits ? '' : ` (music over ${p.maxMusic}s)`}`;
      return o;
    }),
  );
  sel.value = state.platformId;
  $('result').hidden = !lastExport;
  $('export-status').textContent = canRecord()
    ? `${secs(len)} video. Export plays it once in real time, so keep this screen open.`
    : 'This browser can’t record video. Use Safari on iOS 14.5 or newer.';
  $('export').disabled = !canRecord();
  setupStage();
  drawPoster();
}

$('out-platform').addEventListener('change', (e) => {
  state.platformId = e.target.value;
  renderPlatforms();
  setupStage();
  drawPoster();
});

$('quality').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.quality = Number(b.dataset.q);
  $('quality').querySelectorAll('button').forEach((x) => x.setAttribute('aria-pressed', String(x === b)));
});

function outputSize(scale) {
  const p = platform();
  const even = (n) => Math.round(n / 2) * 2; // encoders want even sizes
  return { width: even(p.width * scale), height: even(p.height * scale) };
}

function setupStage() {
  const { width, height } = outputSize(0.4);
  const c = $('out');
  c.width = width;
  c.height = height;
}

// First full-screen clip with the title on it, as a poster before playing.
let posterFrame = null; // canvas holding the poster's video frame, without the title
let posterToken = 0;

function paintPoster() {
  const c = $('out');
  const g = c.getContext('2d');
  g.fillStyle = '#111';
  g.fillRect(0, 0, c.width, c.height);
  if (posterFrame) g.drawImage(posterFrame, 0, 0, c.width, c.height);
  drawTitle(g, c.width, c.height, state.title);
}

function drawPoster() {
  const token = ++posterToken;
  posterFrame = null;
  paintPoster();
  const i = state.slots.findIndex((s, j) => s.kind === 'full' && state.assigned[j]);
  const a = state.assigned[i];
  const clip = a && state.clips.get(a.clipId);
  if (!clip) return;
  const c = $('out');
  const v = loadVideo(clip.url, 'auto');
  waitFor(v, 'loadeddata', 8000)
    .then(() => {
      v.currentTime = a.offset;
      return waitFor(v, 'seeked', 8000);
    })
    .then(() => {
      if (token !== posterToken) return;
      const f = document.createElement('canvas');
      f.width = c.width;
      f.height = c.height;
      drawCover(f.getContext('2d'), v, f.width, f.height);
      posterFrame = f;
      paintPoster();
    })
    .catch(() => {})
    .finally(() => {
      v.removeAttribute('src');
      v.load();
    });
}

function titleChanged() {
  $('out').classList.toggle('draggable', hasTitle(state.title));
  if (!composer) paintPoster();
}

for (const key of ['line1', 'line2', 'script']) {
  $(`title-${key}`).addEventListener('input', (e) => {
    state.title[key] = e.target.value;
    titleChanged();
  });
}

// Font and size apply to the title lines or the handwritten word, whichever
// is picked; position moves both together.
const fontKey = () => (state.titleTarget === 'script' ? 'scriptFont' : 'font');
const sizeKey = () => (state.titleTarget === 'script' ? 'scriptSize' : 'size');

function renderTitleStyle() {
  const t = state.title;
  $('title-target').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.target === state.titleTarget));
  });
  $('fonts').querySelectorAll('button').forEach((b) => {
    b.setAttribute('aria-pressed', String(b.dataset.font === t[fontKey()]));
  });
  const pct = Math.round(t[sizeKey()] * 100);
  $('title-size').value = pct;
  $('title-size-value').textContent = `${pct}%`;
  $('title-x').value = Math.round(t.x * 100);
  $('title-y').value = Math.round(t.y * 100);
}

for (const f of FONTS) {
  const b = document.createElement('button');
  b.dataset.font = f.id;
  b.textContent = f.name;
  b.style.fontFamily = f.stack;
  b.setAttribute('aria-pressed', 'false');
  b.addEventListener('click', () => {
    state.title[fontKey()] = f.id;
    renderTitleStyle();
    titleChanged();
  });
  $('fonts').append(b);
}

$('title-target').addEventListener('click', (e) => {
  const b = e.target.closest('button');
  if (!b) return;
  state.titleTarget = b.dataset.target;
  renderTitleStyle();
});

$('title-size').addEventListener('input', (e) => {
  state.title[sizeKey()] = Number(e.target.value) / 100;
  $('title-size-value').textContent = `${e.target.value}%`;
  titleChanged();
});

for (const axis of ['x', 'y']) {
  $(`title-${axis}`).addEventListener('input', (e) => {
    state.title[axis] = Number(e.target.value) / 100;
    titleChanged();
  });
}

$('title-reset').addEventListener('click', () => {
  Object.assign(state.title, TITLE_DEFAULTS);
  renderTitleStyle();
  titleChanged();
});

// Drag the title on the preview to move it.
let drag = null;
const clampPos = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
$('out').addEventListener('pointerdown', (e) => {
  if (composer || !hasTitle(state.title)) return;
  e.preventDefault();
  $('out').setPointerCapture(e.pointerId);
  const r = $('out').getBoundingClientRect();
  drag = { id: e.pointerId, px: e.clientX, py: e.clientY, x: state.title.x, y: state.title.y, w: r.width, h: r.height };
});
$('out').addEventListener('pointermove', (e) => {
  if (!drag || e.pointerId !== drag.id) return;
  state.title.x = clampPos(drag.x + (e.clientX - drag.px) / drag.w, 0, 1);
  state.title.y = clampPos(drag.y + (e.clientY - drag.py) / drag.h, 0.05, 0.95);
  renderTitleStyle();
  paintPoster();
});
const endDrag = (e) => {
  if (drag && e.pointerId === drag.id) drag = null;
};
$('out').addEventListener('pointerup', endDrag);
$('out').addEventListener('pointercancel', endDrag);

renderTitleStyle();

function makeComposer(scale) {
  const { width, height } = outputSize(scale);
  const base = state.section.start;
  return new Composer({
    canvas: $('out'),
    width,
    height,
    audioCtx: getAudioCtx(),
    audioBuffer: state.music.buffer,
    musicStart: base,
    duration: state.section.end - base,
    segments: state.slots.map((s, i) => {
      const a = state.assigned[i];
      return {
        t0: s.start - base,
        t1: s.end - base,
        until: s.playEnd - base,
        kind: s.kind,
        clip: a ? state.clips.get(a.clipId) : null,
        offset: a?.offset ?? 0,
      };
    }),
    title: { ...state.title },
    // With the stack opening, the title arrives with the middle strip.
    titleStart: (state.slots.find((s) => s.kind === 'middle')?.start ?? base) - base,
  });
}

function setBusy(busy) {
  for (const id of ['export', 'out-platform']) $(id).disabled = busy;
  $('quality').querySelectorAll('button').forEach((b) => (b.disabled = busy));
  document.querySelectorAll('.step').forEach((b) => (b.disabled = busy || b.disabled));
  if (!busy) renderSteps();
}

function stopComposer() {
  composer?.stop();
  composer = null;
}

const progress = (f) => ($('export-progress').firstElementChild.style.width = `${Math.min(100, f * 100)}%`);

$('preview').addEventListener('click', async () => {
  if (composer) return stopComposer();
  getAudioCtx().resume();
  composer = makeComposer(0.4);
  $('preview').textContent = '■ Stop';
  setBusy(true);
  try {
    await composer.play({ onProgress: progress });
  } finally {
    composer = null;
    $('preview').textContent = '▶ Preview';
    setBusy(false);
    progress(0);
  }
});

$('export').addEventListener('click', async () => {
  stopComposer();
  getAudioCtx().resume();
  let wakeLock = null;
  try {
    wakeLock = await navigator.wakeLock?.request('screen');
  } catch {}
  composer = makeComposer(state.quality);
  const mine = composer;
  $('preview').disabled = true;
  setBusy(true);
  $('result').hidden = true;
  const total = state.section.end - state.section.start;
  const onHide = () => {
    if (document.hidden) {
      mine.stop();
      $('export-status').textContent = 'Export stopped because the app left the screen. Keep it open and try again.';
    }
  };
  document.addEventListener('visibilitychange', onHide);
  try {
    const blob = await mine.play({
      record: true,
      onProgress: (f) => {
        progress(f);
        $('export-status').textContent = `Recording… ${Math.ceil(total * (1 - f))}s left. Keep this screen open.`;
      },
    });
    if (blob) {
      showResult(blob);
      $('export-status').textContent = `Done: ${(blob.size / 1e6).toFixed(1)} MB, ${outputSize(state.quality).width}×${outputSize(state.quality).height}.`;
    }
  } catch (err) {
    console.error(err);
    $('export-status').textContent = `Export failed: ${err.message}`;
  } finally {
    document.removeEventListener('visibilitychange', onHide);
    wakeLock?.release().catch(() => {});
    composer = null;
    $('preview').disabled = false;
    setBusy(false);
    setupStage();
    paintPoster();
    progress(0);
  }
});

function showResult(blob) {
  if (lastExport) URL.revokeObjectURL(lastExport.url);
  const ext = blob.type.includes('mp4') ? 'mp4' : 'webm';
  const name = `clipclip-${state.platformId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.${ext}`;
  const url = URL.createObjectURL(blob);
  lastExport = { blob, url, name };
  $('result-video').src = url;
  $('download').href = url;
  $('download').download = name;
  $('result').hidden = false;
  $('result').scrollIntoView({ behavior: 'smooth' });
}

$('save').addEventListener('click', async () => {
  if (!lastExport) return;
  const file = new File([lastExport.blob], lastExport.name, { type: lastExport.blob.type });
  if (navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  $('download').click();
});

// ---------- start ----------

renderPlatforms();
renderThemes();
renderSteps();
