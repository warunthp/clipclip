// Visual themes. A theme sets the opening (which changes slot timing) and
// how the title is drawn. Add a theme by adding an entry here.

export const THEMES = [
  {
    id: 'simple',
    name: 'Simple cuts',
    description: 'Full-screen hard cuts on the beat. The title, if you add one, shows from the start.',
    intro: null,
  },
  {
    id: 'stack',
    name: 'Stack intro',
    description: 'Opens on black, three strips stack in on the beat (top, bottom, middle), then full-screen cuts. The title arrives with the middle strip.',
    intro: 'stack',
  },
];

export function getTheme(id) {
  return THEMES.find((t) => t.id === id) ?? THEMES[0];
}

// Where each slot kind is drawn, as fractions of the frame: [x, y, w, h].
export const REGIONS = {
  full: [0, 0, 1, 1],
  top: [0, 0, 1, 1 / 3],
  middle: [0, 1 / 3, 1, 1 / 3],
  bottom: [0, 2 / 3, 1, 1 / 3],
};

export const SLOT_LABELS = {
  black: 'Opening (black)',
  top: 'Top strip',
  bottom: 'Bottom strip',
  middle: 'Middle strip',
  full: '',
};

// Fonts built into iOS and macOS, so titles need no download. Each has a
// fallback stack for other systems.
export const FONTS = [
  { id: 'baskerville', name: 'Baskerville', stack: 'Baskerville, "Libre Baskerville", Georgia, serif' },
  { id: 'didot', name: 'Didot', stack: 'Didot, "Bodoni 72", "Playfair Display", Georgia, serif' },
  { id: 'bodoni', name: 'Bodoni 72', stack: '"Bodoni 72", Didot, "Bodoni MT", Georgia, serif' },
  { id: 'georgia', name: 'Georgia', stack: 'Georgia, "Times New Roman", serif' },
  { id: 'palatino', name: 'Palatino', stack: 'Palatino, "Palatino Linotype", "Book Antiqua", serif' },
  { id: 'times', name: 'Times New Roman', stack: '"Times New Roman", Times, serif' },
  { id: 'charter', name: 'Charter', stack: 'Charter, "Bitstream Charter", Georgia, serif' },
  { id: 'avenir', name: 'Avenir Next', stack: '"Avenir Next", Avenir, "Segoe UI", sans-serif' },
  { id: 'futura', name: 'Futura', stack: 'Futura, "Century Gothic", "Trebuchet MS", sans-serif' },
  { id: 'helvetica', name: 'Helvetica Neue', stack: '"Helvetica Neue", Helvetica, Arial, sans-serif' },
  { id: 'gill', name: 'Gill Sans', stack: '"Gill Sans", "Gill Sans MT", Calibri, sans-serif' },
  { id: 'optima', name: 'Optima', stack: 'Optima, Candara, "Segoe UI", sans-serif' },
  { id: 'copperplate', name: 'Copperplate', stack: 'Copperplate, "Copperplate Gothic Light", serif' },
  { id: 'typewriter', name: 'American Typewriter', stack: '"American Typewriter", "Courier New", monospace' },
  { id: 'marker', name: 'Marker Felt', stack: '"Marker Felt", "Comic Sans MS", cursive' },
  { id: 'chalkboard', name: 'Chalkboard SE', stack: '"Chalkboard SE", Chalkboard, "Comic Sans MS", cursive' },
  { id: 'noteworthy', name: 'Noteworthy', stack: 'Noteworthy, "Segoe Print", cursive' },
  { id: 'snell', name: 'Snell Roundhand', stack: '"Snell Roundhand", "Apple Chancery", "Segoe Script", cursive' },
  { id: 'savoye', name: 'Savoye LET', stack: '"Savoye LET", "Snell Roundhand", "Brush Script MT", cursive' },
  { id: 'bradley', name: 'Bradley Hand', stack: '"Bradley Hand", "Segoe Print", cursive' },
];

export function getFont(id) {
  return FONTS.find((f) => f.id === id) ?? FONTS[0];
}

// Defaults for the title's look. size and scriptSize scale the automatic
// size (1 = fits the frame); x and y are the block's center as frame fractions.
export const TITLE_DEFAULTS = {
  font: 'baskerville',
  scriptFont: 'snell',
  size: 1,
  scriptSize: 1,
  x: 0.5,
  y: 0.45,
};

export function hasTitle(title) {
  return Boolean(title && (title.line1?.trim() || title.line2?.trim() || title.script?.trim()));
}

// White title lines centered on (x, y), with a handwritten word
// overlapping just under them.
export function drawTitle(g, w, h, title) {
  if (!hasTitle(title)) return;
  const t = { ...TITLE_DEFAULTS, ...title };
  const lines = [t.line1, t.line2].map((s) => s?.trim()).filter(Boolean);
  const script = t.script?.trim();
  const serif = getFont(t.font).stack;
  const scriptStack = getFont(t.scriptFont).stack;

  g.save();
  g.textAlign = 'center';
  g.textBaseline = 'alphabetic';
  g.fillStyle = '#fff';
  g.shadowColor = 'rgba(0, 0, 0, 0.45)';
  g.shadowBlur = w * 0.012;
  g.shadowOffsetY = w * 0.002;

  // Automatic size: up to 9.5% of the width with every line in 84% of it.
  // The user's size scales that.
  let size = w * 0.095;
  g.font = `${size}px ${serif}`;
  const widest = Math.max(1, ...lines.map((l) => g.measureText(l).width));
  const auto = Math.min(size, (size * w * 0.84) / widest);
  size = auto * t.size;
  g.font = `${size}px ${serif}`;

  const cx = t.x * w;
  const lineH = size * 1.12;
  const scriptSize = auto * 1.15 * t.scriptSize;
  const blockH = lines.length * lineH + (script ? scriptSize * (lines.length ? 0.35 : 0.8) : 0);
  let y = t.y * h - blockH / 2 + size;
  for (const line of lines) {
    g.fillText(line, cx, y);
    y += lineH;
  }
  if (script) {
    g.font = `${scriptSize}px ${scriptStack}`;
    g.globalAlpha = 0.9;
    g.shadowBlur = w * 0.008;
    g.fillText(script, cx, lines.length ? y - lineH + size * 0.78 : y - size + scriptSize * 0.8);
  }
  g.restore();
}
