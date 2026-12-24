// The song player in JoltDesk Web: behind the login, on a narrow phone screen, by touch, in dark and light themes.
// Runs in Playwright's Chromium, or in an installed browser with JOLT_CHECK_CHANNEL=msedge.
import {chromium,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {createHosted} from '../hosted.mjs';
import {writeLogin} from '../hosted-auth.mjs';
import {startServer} from '../server.mjs';
import {pictureServer,GOOD} from './picture-server.mjs';

const dir=path.resolve('work/songs-hosted-ui-'+Date.now()),dataDir=path.join(dir,'data'),shots=path.resolve('work/screenshots');await fs.mkdir(dataDir,{recursive:true});await fs.mkdir(shots,{recursive:true});
await writeLogin(dataDir,{username:'tester',password:'fixture password'});
const a16=await pictureServer();a16.state.first='Making the song.\n';a16.state.answer=a16.songLink(GOOD);
let server,browser;
try{
  server=await startServer({dataDir,hosted:await createHosted({hosts:['127.0.0.1'],projectsDir:path.join(dir,'projects'),dataDir}),autoStartUpdates:false});
  browser=await chromium.launch(process.env.JOLT_CHECK_CHANNEL?{channel:process.env.JOLT_CHECK_CHANNEL}:{});
  const page=await (await browser.newContext({viewport:{width:320,height:700},isMobile:true,hasTouch:true,deviceScaleFactor:2})).newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(/Content.Security.Policy/i.test(m.text()))errors.push(m.text());});
  await page.goto(server.url);await page.fill('#username','tester');await page.fill('#password','fixture password');await page.click('#submit');await expect(page.locator('#server-files')).toBeAttached();
  await page.evaluate(async body=>{const r=await fetch('/api/connect',{method:'POST',headers:{'Content-Type':'application/json','X-Bolt-Token':window.BOLT_TOKEN},body:JSON.stringify(body)});if(!r.ok)throw new Error(await r.text());},{provider:'local',baseUrl:a16.url,profile:'generic',name:'a16',key:'',maxTokens:'auto'});
  await page.reload();await page.fill('#prompt','Write a ballad');await page.click('#send');
  const player=page.locator('.server-song'),play=player.locator('.song-play'),seek=player.locator('.song-seek');
  await expect(play).toBeVisible({timeout:20000});await expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  await play.tap();await expect(play).toHaveAccessibleName('Pause song');await expect(player.locator('.song-time')).toHaveText('0:01 / 2:10');
  const track=await seek.boundingBox();await page.touchscreen.tap(track.x+track.width/2,track.y+track.height/2);await expect(player.locator('.song-time')).toHaveText(/^1:0\d \/ 2:10$/);
  // Everything stays on the screen, with a usable seek bar.
  for(const part of [player,play,seek,player.getByRole('button',{name:'Save'})]){const box=await part.boundingBox();assert.ok(box.x>=0&&box.x+box.width<=320,JSON.stringify(box));}
  assert.ok(track.width>=80,'seek bar '+track.width);assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.screenshot({path:path.join(shots,'song-phone-dark.png')});
  await page.evaluate(()=>localStorage.setItem('bolt-theme','light'));await page.reload();
  await expect(page.locator('body')).toHaveClass(/light/);await page.locator('#mobile-sidebar').click();await page.locator('.open-chat',{hasText:'Write a ballad'}).click();
  await expect(play).toBeVisible({timeout:20000});await page.keyboard.press('Escape');await seek.evaluate(input=>{input.value='40';input.dispatchEvent(new Event('input',{bubbles:true}));});await page.waitForTimeout(400);
  await page.screenshot({path:path.join(shots,'song-phone-light.png')});
  assert.deepEqual(errors,[]);
  console.log('SONGS HOSTED UI PASS: the player works by touch behind the login and fits a 320px screen.');
}finally{await browser?.close();server?.close();a16.close();}
