import { test } from 'node:test';
import assert from 'node:assert/strict';
import { analyzeMusic, buildSlots, computeSlots, sectionEnd, suggestSection } from '../js/beat.js';
import { getPlatform, maxSectionLength } from '../js/platforms.js';

const SR = 44100;

// Kick-like click track; `loudFrom`/`loudTo` (seconds) mark a louder part.
function clickTrack({ bpm, seconds, offset = 0, loudFrom = Infinity, loudTo = Infinity }) {
  const x = new Float32Array(SR * seconds);
  const period = 60 / bpm;
  let seed = 1;
  const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.02;
  for (let i = 0; i < x.length; i++) x[i] = noise();
  for (let t = offset; t < seconds; t += period) {
    const gain = t >= loudFrom && t < loudTo ? 1 : 0.3;
    const s0 = Math.round(t * SR);
    for (let j = 0; j < 2000 && s0 + j < x.length; j++) {
      x[s0 + j] += gain * Math.sin((2 * Math.PI * 80 * j) / SR) * Math.exp(-j / 400);
    }
  }
  return x;
}

for (const bpm of [90, 120, 128, 150]) {
  test(`detects ${bpm} BPM and beats on the clicks`, () => {
    const offset = 0.37;
    const a = analyzeMusic([clickTrack({ bpm, seconds: 40, offset })], SR);
    assert.ok(Math.abs(a.bpm - bpm) < 2, `bpm ${a.bpm}`);
    const period = 60 / bpm;
    const inside = a.beats.filter((b) => b > 2 && b < 38);
    for (const b of inside) {
      const phase = (((b - offset) % period) + period) % period;
      const err = Math.min(phase, period - phase);
      assert.ok(err < 0.04, `beat ${b.toFixed(3)} is ${err.toFixed(3)}s off the grid`);
    }
  });
}

test('suggests the loud section and keeps it under the platform limit', () => {
  const a = analyzeMusic([clickTrack({ bpm: 120, seconds: 120, offset: 0.1, loudFrom: 60, loudTo: 95 })], SR);
  const max = maxSectionLength(getPlatform('tiktok'), a.duration);
  const s = suggestSection(a, 30, max);
  assert.ok(s.start >= 58 && s.start <= 66, `start ${s.start}`);
  assert.ok(s.end - s.start <= 30.12 + 1e-6);
  assert.ok(s.end - s.start > 28);

  // Loud part shorter than the section: still start where it comes in.
  const b = analyzeMusic([clickTrack({ bpm: 120, seconds: 120, offset: 0.1, loudFrom: 40, loudTo: 60 })], SR);
  const s2 = suggestSection(b, 30, max);
  assert.ok(s2.start >= 38 && s2.start <= 41, `start ${s2.start}`);

  const long = suggestSection(a, 200, max);
  assert.ok(long.end - long.start <= 60 - 0.4 + 1e-6, `length ${long.end - long.start}`);
});

test('section end never passes the limit even without beats near it', () => {
  const beats = [0, 0.5, 1, 1.5, 2];
  assert.equal(sectionEnd(beats, 0, 10, 8, 20), 8);
  assert.equal(sectionEnd(beats, 0, 1.7, 8, 20), 1.5);
});

test('slots tile the section with no gaps and land on beats', () => {
  const a = analyzeMusic([clickTrack({ bpm: 120, seconds: 40, offset: 0.25 })], SR);
  const start = a.beats[8];
  const end = a.beats[40];
  const slots = computeSlots(a, start, end, 4);
  assert.equal(slots[0].start, start);
  assert.equal(slots.at(-1).end, end);
  for (let i = 1; i < slots.length; i++) assert.equal(slots[i].start, slots[i - 1].end);
  assert.equal(slots.length, 8);
  for (const s of slots) assert.ok(Math.abs(s.end - s.start - 2) < 0.06);
});

test('stack opening: black, then top, bottom, middle strips one beat each, then full cuts', () => {
  const a = analyzeMusic([clickTrack({ bpm: 120, seconds: 40, offset: 0.25 })], SR);
  const start = a.beats[8];
  const end = a.beats[40];
  const slots = buildSlots(a, start, end, 2, 'stack');
  assert.deepEqual(slots.slice(0, 5).map((s) => s.kind), ['black', 'top', 'bottom', 'middle', 'full']);
  for (const s of slots.slice(0, 4)) assert.ok(Math.abs(s.end - s.start - 0.5) < 0.04);
  const introEnd = slots[3].end;
  for (const s of slots.slice(1, 4)) assert.equal(s.playEnd, introEnd);
  for (let i = 1; i < slots.length; i++) assert.equal(slots[i].start, slots[i - 1].end);
  assert.equal(slots.at(-1).end, end);
  for (const s of slots.slice(4)) assert.equal(s.kind, 'full');

  // Starting between beats: the black opening runs to the first beat.
  const off = buildSlots(a, 0, end, 2, 'stack');
  assert.equal(off[0].kind, 'black');
  assert.ok(Math.abs(off[0].end - a.beats[0]) < 1e-9 || off[0].end > 0.2);

  // Too short for an opening: plain cuts.
  const tiny = buildSlots(a, start, a.beats[11], 1, 'stack');
  assert.ok(tiny.every((s) => s.kind === 'full'));
});
