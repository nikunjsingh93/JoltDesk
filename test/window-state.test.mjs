import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
const { windowOptions, trackWindow } = createRequire(import.meta.url)('../window-state.cjs');

const screen = { getAllDisplays: () => [{ workArea: { x: 0, y: 0, width: 1920, height: 1080 } }] };
const dir = () => mkdtempSync(path.join(tmpdir(), 'jolt-window-'));

test('first launch uses the default size and is not maximized', () => {
  const r = windowOptions(dir(), screen);
  assert.deepEqual(r.options, { width: 1360, height: 900 });
  assert.equal(r.maximized, false);
});

test('a saved maximized state and normal bounds are restored', () => {
  const d = dir();
  writeFileSync(path.join(d, 'window-state.json'), JSON.stringify({ x: 100, y: 80, width: 1200, height: 800, maximized: true }));
  const r = windowOptions(d, screen);
  assert.deepEqual(r.options, { width: 1200, height: 800, x: 100, y: 80 });
  assert.equal(r.maximized, true);
});

test('a position on a disconnected display is dropped but the size is kept', () => {
  const d = dir();
  writeFileSync(path.join(d, 'window-state.json'), JSON.stringify({ x: 5000, y: 80, width: 1200, height: 800, maximized: false }));
  assert.deepEqual(windowOptions(d, screen).options, { width: 1200, height: 800 });
});

test('a corrupt state file falls back to defaults', () => {
  const d = dir();
  writeFileSync(path.join(d, 'window-state.json'), '{nope');
  assert.deepEqual(windowOptions(d, screen).options, { width: 1360, height: 900 });
});

test('maximizing saves the maximized flag with the last normal bounds', () => {
  const d = dir(), file = path.join(d, 'window-state.json');
  const window = Object.assign(new EventEmitter(), {
    max: true,
    isDestroyed: () => false, isMinimized: () => false, isFullScreen: () => false,
    isMaximized() { return this.max; },
    getNormalBounds: () => ({ x: 10, y: 20, width: 1000, height: 700 }),
    getBounds: () => ({ x: 0, y: 0, width: 1920, height: 1080 }),
  });
  trackWindow(window, file);
  window.emit('close');
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { x: 10, y: 20, width: 1000, height: 700, maximized: true });
  window.max = false;
  window.emit('close');
  assert.equal(JSON.parse(readFileSync(file, 'utf8')).maximized, false);
});
