import { _electron, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
// Packaged check: a maximized window opens maximized again, and a normal window keeps its size.
// Usage: BOLT_TEST_BUILD_DIR=release-build node test/window-state-check.mjs
const dir = path.resolve('work/window-state-' + Date.now());
await fs.mkdir(dir, { recursive: true });
const env = { ...process.env, BOLT_DATA_DIR: dir, PI_BOLT_PATH: 'C:\\no-external-engine\\pi-bolt.exe' };
delete env.ELECTRON_RUN_AS_NODE;
const exe = path.join(process.env.BOLT_TEST_BUILD_DIR || 'release', 'win-arm64-unpacked', 'JoltDesk.exe');
const launch = () => _electron.launch({ executablePath: exe, args: [], env });
const state = app => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; return { maximized: w.isMaximized(), bounds: w.getNormalBounds() }; });
let app;
try {
  app = await launch(); await app.firstWindow();
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].maximize());
  await expect.poll(async () => (await state(app)).maximized).toBe(true);
  await app.close();

  app = await launch(); await app.firstWindow();
  await expect.poll(async () => (await state(app)).maximized).toBe(true);
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setBounds({ x: 120, y: 90, width: 1111, height: 777 }); });
  await expect.poll(async () => (await state(app)).bounds.width).toBeGreaterThan(1100);
  await app.close();

  app = await launch(); await app.firstWindow();
  const s = await state(app);
  if (s.maximized || Math.abs(s.bounds.width - 1111) > 3 || Math.abs(s.bounds.height - 777) > 3) throw new Error('Window did not restore its normal size: ' + JSON.stringify(s));
  await app.close();
  console.log('WINDOW STATE PASS: maximized state and normal size are restored on the next launch.');
} finally { await app?.close().catch(() => {}); }
