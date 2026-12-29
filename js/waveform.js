// Waveform with a draggable section, slot cut lines and a playhead.

export function computePeaks(audioBuffer, buckets = 1200) {
  const data = audioBuffer.getChannelData(0);
  const size = Math.max(1, Math.floor(data.length / buckets));
  const peaks = new Float32Array(buckets);
  for (let b = 0; b < buckets; b++) {
    let max = 0;
    const end = Math.min(data.length, (b + 1) * size);
    for (let i = b * size; i < end; i += 4) max = Math.max(max, Math.abs(data[i]));
    peaks[b] = max;
  }
  const top = Math.max(...peaks) || 1;
  for (let b = 0; b < buckets; b++) peaks[b] /= top;
  return peaks;
}

export class WaveformView {
  constructor(canvas, { onMove }) {
    this.canvas = canvas;
    this.onMove = onMove;
    this.peaks = null;
    this.duration = 1;
    this.section = { start: 0, end: 0 };
    this.cuts = [];
    this.playhead = null;
    this.locked = false;
    this.grab = null;
    canvas.addEventListener('pointerdown', (e) => this.#down(e));
    canvas.addEventListener('pointermove', (e) => this.#move(e));
    canvas.addEventListener('pointerup', (e) => this.#up(e));
    canvas.addEventListener('pointercancel', (e) => this.#up(e));
    new ResizeObserver(() => this.draw()).observe(canvas);
  }

  set({ peaks, duration, section, cuts }) {
    if (peaks) this.peaks = peaks;
    if (duration) this.duration = duration;
    if (section) this.section = section;
    if (cuts) this.cuts = cuts;
    this.draw();
  }

  setPlayhead(t) {
    this.playhead = t;
    this.draw();
  }

  #timeAt(e) {
    const r = this.canvas.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)) * this.duration;
  }

  #down(e) {
    if (this.locked || !this.peaks) return;
    this.canvas.setPointerCapture(e.pointerId);
    const t = this.#timeAt(e);
    const { start, end } = this.section;
    const len = end - start;
    // Grab inside the section keeps the finger's spot; outside centres it there.
    this.grab = t >= start && t <= end ? t - start : len / 2;
    this.onMove(t - this.grab, false);
  }

  #move(e) {
    if (this.grab == null) return;
    this.onMove(this.#timeAt(e) - this.grab, false);
  }

  #up(e) {
    if (this.grab == null) return;
    this.onMove(this.#timeAt(e) - this.grab, true);
    this.grab = null;
  }

  draw() {
    const c = this.canvas;
    const dpr = window.devicePixelRatio || 1;
    const w = Math.round(c.clientWidth * dpr);
    const h = Math.round(c.clientHeight * dpr);
    if (!w || !h) return;
    if (c.width !== w || c.height !== h) {
      c.width = w;
      c.height = h;
    }
    const g = c.getContext('2d');
    g.clearRect(0, 0, w, h);
    if (!this.peaks) return;
    const x = (t) => (t / this.duration) * w;
    const sx = x(this.section.start);
    const ex = x(this.section.end);

    g.fillStyle = 'rgba(255, 92, 138, 0.18)';
    g.fillRect(sx, 0, ex - sx, h);

    const n = this.peaks.length;
    const barW = w / n;
    for (let i = 0; i < n; i++) {
      const px = i * barW;
      const inside = px >= sx && px <= ex;
      g.fillStyle = inside ? '#ff5c8a' : 'rgba(255,255,255,0.28)';
      const bh = Math.max(1, this.peaks[i] * h * 0.9);
      g.fillRect(px, (h - bh) / 2, Math.max(1, barW - 0.5), bh);
    }

    g.fillStyle = 'rgba(255,255,255,0.85)';
    for (const t of this.cuts) g.fillRect(x(t) - dpr / 2, 0, dpr, h);

    g.fillStyle = '#ff5c8a';
    g.fillRect(sx - dpr, 0, 2 * dpr, h);
    g.fillRect(ex - dpr, 0, 2 * dpr, h);

    if (this.playhead != null) {
      g.fillStyle = '#ffe14d';
      g.fillRect(x(this.playhead) - dpr, 0, 2 * dpr, h);
    }
  }
}
