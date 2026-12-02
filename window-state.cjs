// Remembers the main window's size, position and maximized state between launches.
const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS = { width: 1360, height: 900 };

function readState(file) {
  try {
    const s = JSON.parse(fs.readFileSync(file, 'utf8'));
    const ok = n => Number.isFinite(n);
    return {
      width: ok(s.width) && s.width >= 400 ? Math.round(s.width) : DEFAULTS.width,
      height: ok(s.height) && s.height >= 300 ? Math.round(s.height) : DEFAULTS.height,
      x: ok(s.x) ? Math.round(s.x) : undefined,
      y: ok(s.y) ? Math.round(s.y) : undefined,
      maximized: s.maximized === true,
    };
  } catch {
    return { ...DEFAULTS, maximized: false };
  }
}

// A saved position is used only when it still lies on a connected display.
function visibleOn(screen, s) {
  if (s.x === undefined || s.y === undefined) return false;
  return screen.getAllDisplays().some(d => {
    const a = d.workArea;
    return s.x < a.x + a.width - 80 && s.x + s.width > a.x + 80 && s.y < a.y + a.height - 40 && s.y >= a.y - 20;
  });
}

function windowOptions(dataDir, screen) {
  const file = path.join(dataDir, 'window-state.json');
  const s = readState(file);
  const options = { width: s.width, height: s.height };
  if (visibleOn(screen, s)) { options.x = s.x; options.y = s.y; }
  return { file, options, maximized: s.maximized };
}

function trackWindow(window, file) {
  let timer = null;
  const save = () => {
    if (window.isDestroyed() || window.isMinimized() || window.isFullScreen()) return;
    const maximized = window.isMaximized();
    // While maximized, keep the last normal size so un-maximizing restores it.
    const b = maximized ? window.getNormalBounds() : window.getBounds();
    try { fs.writeFileSync(file, JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized })); } catch {}
  };
  const later = () => { clearTimeout(timer); timer = setTimeout(save, 400); };
  for (const event of ['resize', 'move', 'maximize', 'unmaximize']) window.on(event, later);
  window.on('close', () => { clearTimeout(timer); save(); });
}

module.exports = { windowOptions, trackWindow };
