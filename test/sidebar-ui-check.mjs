import {_electron} from '@playwright/test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {startServer} from '../server.mjs';
// The sidebar in the desktop window: beside the chat when wide, over it when narrow.
const dir=path.resolve('work/sidebar-ui-'+Date.now()),server=await startServer({dataDir:dir,autoStartUpdates:false}),env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;let app;
try{
  app=await _electron.launch(process.env.BOLT_TEST_PACKAGED?{executablePath:path.join(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked','JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});const page=await app.firstWindow();await page.locator('#prompt').waitFor();
  const shown=()=>page.locator('#sidebar').evaluate(el=>{const r=el.getBoundingClientRect();return r.width>0&&r.right>1;});
  const until=async(value,what)=>{for(let i=0;i<60;i++){if(await shown()===value)return;await page.waitForTimeout(50);}throw new Error(what);};
  await page.setViewportSize({width:1200,height:800});await until(true,'wide: open at first');
  for(let i=0;i<2;i++){await page.click('#collapse');await until(false,'wide: one click hides');await page.click('#mobile-sidebar');await until(true,'wide: one click shows');}
  assert.equal(await page.locator('#sidebar-backdrop').isVisible(),false);
  await page.click('#collapse');await page.setViewportSize({width:600,height:800});await until(false,'narrow: closed at first');
  for(let i=0;i<2;i++){await page.click('#mobile-sidebar');await until(true,'narrow: one click opens');await page.click('#collapse');await until(false,'narrow: button closes');}
  await page.click('#mobile-sidebar');await until(true,'narrow: opens');await page.mouse.click(560,400);await until(false,'narrow: click beside closes');
  await page.click('#mobile-sidebar');await page.setViewportSize({width:1200,height:800});await until(true,'wide again: beside the chat');assert.equal(await page.locator('#sidebar-backdrop').isVisible(),false);
  console.log('Sidebar check passed.');
}finally{await app?.close();server.close();}
