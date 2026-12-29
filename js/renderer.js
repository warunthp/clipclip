// Plays the slots in sync with the music on a canvas, and optionally records
// canvas + music into a video file with MediaRecorder.

import { REGIONS, drawTitle } from './themes.js';

const RECORDER_TYPES = [
  'video/mp4;codecs=avc1.42E01E,mp4a.40.2',
  'video/mp4;codecs=avc1,mp4a',
  'video/mp4',
  'video/webm;codecs=vp9,opus',
  'video/webm;codecs=vp8,opus',
  'video/webm',
];

export function pickRecorderType() {
  if (typeof MediaRecorder === 'undefined') return null;
  return RECORDER_TYPES.find((t) => MediaRecorder.isTypeSupported(t)) ?? '';
}

export function canRecord() {
  return (
    typeof MediaRecorder !== 'undefined' &&
    typeof HTMLCanvasElement.prototype.captureStream === 'function' &&
    typeof AudioContext !== 'undefined' &&
    typeof AudioContext.prototype.createMediaStreamDestination === 'function'
  );
}

function once(target, event, timeoutMs) {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      target.removeEventListener(event, done);
      resolve();
    };
    const timer = setTimeout(done, timeoutMs);
    target.addEventListener(event, done);
  });
}

// Draws `video` into the box at (x, y) so it fills it, cropping the overflow.
export function drawCover(g, video, w, h, x = 0, y = 0) {
  const vw = video.videoWidth;
  const vh = video.videoHeight;
  if (!vw || !vh) return false;
  const s = Math.max(w / vw, h / vh);
  const dw = vw * s;
  const dh = vh * s;
  g.save();
  g.beginPath();
  g.rect(x, y, w, h);
  g.clip();
  g.drawImage(video, x + (w - dw) / 2, y + (h - dh) / 2, dw, dh);
  g.restore();
  return true;
}

export class Composer {
  // segments: [{ t0, t1, until, kind, clip: {url} | null, offset }], times relative to the
  // music start. A segment shows from t0 until `until` in its region (see REGIONS);
  // kind 'black' shows nothing. The title shows from `titleStart`.
  constructor({ canvas, width, height, audioCtx, audioBuffer, musicStart, duration, segments, title = null, titleStart = 0 }) {
    Object.assign(this, { canvas, width, height, audioCtx, audioBuffer, musicStart, duration, segments, title, titleStart });
    this.videos = new Map();
    this.stopped = false;
    canvas.width = width;
    canvas.height = height;
    this.g = canvas.getContext('2d');
  }

  async #prepare(i) {
    const seg = this.segments[i];
    if (!seg?.clip || this.videos.has(i)) return;
    const v = document.createElement('video');
    v.muted = true;
    v.playsInline = true;
    v.setAttribute('playsinline', '');
    v.preload = 'auto';
    v.src = seg.clip.url;
    this.videos.set(i, v);
    if (v.readyState < 1) await once(v, 'loadedmetadata', 4000);
    v.currentTime = seg.offset;
    await once(v, 'seeked', 4000);
  }

  #release(i) {
    const v = this.videos.get(i);
    if (!v) return;
    v.pause();
    v.removeAttribute('src');
    v.load();
    this.videos.delete(i);
  }

  #segmentAt(t) {
    const segs = this.segments;
    for (let i = 0; i < segs.length; i++) if (t < segs[i].t1) return i;
    return segs.length - 1;
  }

  #visibleAt(t) {
    const out = [];
    this.segments.forEach((s, i) => {
      if (s.t0 <= t && t < s.until) out.push(i);
    });
    return out;
  }

  // Draws everything visible at time t. If a clip isn't ready yet the frame is
  // skipped, so the last frame stays rather than flashing black.
  #draw(t) {
    const { g, width: w, height: h } = this;
    const visible = this.#visibleAt(t);
    for (const i of visible) {
      const seg = this.segments[i];
      const v = this.videos.get(i);
      if (seg.clip && (!v || v.readyState < 2)) return;
    }
    g.fillStyle = '#000';
    g.fillRect(0, 0, w, h);
    for (const i of visible) {
      const seg = this.segments[i];
      const [rx, ry, rw, rh] = REGIONS[seg.kind] ?? REGIONS.full;
      const box = [Math.round(rx * w), Math.round(ry * h), Math.round(rw * w), Math.round(rh * h)];
      if (!seg.clip) {
        if (seg.kind !== 'black') this.#drawEmpty(i, box);
        continue;
      }
      const v = this.videos.get(i);
      const want = seg.offset + (t - seg.t0);
      // Correct only large drift: seeking a playing video stalls it on iOS.
      if (!v.paused && !v.ended && want < v.duration && Math.abs(v.currentTime - want) > 0.4) v.currentTime = want;
      drawCover(g, v, box[2], box[3], box[0], box[1]);
    }
    if (t >= this.titleStart) drawTitle(g, w, h, this.title);
  }

  #drawEmpty(i, [x, y, w, h]) {
    const g = this.g;
    g.fillStyle = '#111';
    g.fillRect(x, y, w, h);
    g.fillStyle = '#666';
    g.font = `${Math.round(this.width / 18)}px -apple-system, sans-serif`;
    g.textAlign = 'center';
    g.fillText('Empty slot', x + w / 2, y + h / 2);
  }

  // Plays the composition. With record=true, resolves with the recorded Blob.
  async play({ record = false, monitor = true, onProgress = () => {} } = {}) {
    const ctx = this.audioCtx;
    await ctx.resume();
    await Promise.all([0, 1, 2, 3].map((i) => this.#prepare(i)));
    if (this.stopped) return null;

    const gain = ctx.createGain();
    if (monitor) gain.connect(ctx.destination);
    const src = ctx.createBufferSource();
    src.buffer = this.audioBuffer;
    src.connect(gain);

    let recorder = null;
    let chunks = [];
    let type = '';
    if (record) {
      const dest = ctx.createMediaStreamDestination();
      gain.connect(dest);
      const stream = new MediaStream([
        ...this.canvas.captureStream(30).getVideoTracks(),
        ...dest.stream.getAudioTracks(),
      ]);
      type = pickRecorderType();
      const bitrate = Math.round(this.width * this.height * 30 * 0.13);
      recorder = new MediaRecorder(stream, {
        ...(type ? { mimeType: type } : {}),
        videoBitsPerSecond: bitrate,
        audioBitsPerSecond: 192000,
      });
      recorder.ondataavailable = (e) => e.data.size && chunks.push(e.data);
    }

    this.#draw(0);
    const lead = 0.15;
    const t0 = ctx.currentTime + lead;
    const fade = Math.min(0.5, this.duration / 4);
    gain.gain.setValueAtTime(0, t0);
    gain.gain.linearRampToValueAtTime(1, t0 + 0.03);
    gain.gain.setValueAtTime(1, t0 + this.duration - fade);
    gain.gain.linearRampToValueAtTime(0, t0 + this.duration);
    recorder?.start(500);
    src.start(t0, this.musicStart, this.duration);
    this.source = src;

    const started = new Set();
    await new Promise((resolve) => {
      const tick = () => {
        if (this.stopped) return resolve();
        const t = ctx.currentTime - t0;
        if (t >= this.duration) return resolve();
        const now = Math.max(0, t);
        if (t >= 0) {
          for (const i of this.#visibleAt(now)) {
            if (started.has(i)) continue;
            started.add(i);
            this.videos.get(i)?.play().catch(() => {});
          }
          for (const i of [...this.videos.keys()]) if (this.segments[i].until <= now) this.#release(i);
          const cut = this.#segmentAt(now);
          this.#prepare(cut + 1);
          this.#prepare(cut + 2);
        }
        this.#draw(now);
        onProgress(now / this.duration);
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    });

    try {
      src.stop();
    } catch {}
    for (const k of [...this.videos.keys()]) this.#release(k);
    if (!recorder) return null;
    await new Promise((resolve) => {
      recorder.onstop = resolve;
      recorder.stop();
    });
    if (this.stopped) return null;
    return new Blob(chunks, { type: (recorder.mimeType || type || 'video/mp4').split(';')[0] });
  }

  stop() {
    this.stopped = true;
    try {
      this.source?.stop();
    } catch {}
  }
}
