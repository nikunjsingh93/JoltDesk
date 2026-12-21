// Browser check of hosted mode with the real engine: log in, watch a file being written,
// close the tab, come back on a phone-sized screen while it still runs, preview, undo, reconnect.
import assert from 'node:assert/strict';
import { chromium, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHosted } from '../hosted.mjs';
import { writeLogin } from '../hosted-auth.mjs';
import { findChromium } from '../hosted-browser.mjs';
import { createServer } from 'node:http';
import { startServer } from '../server.mjs';
import { mockProvider, testModel } from './mock-provider.mjs';
const dir=path.resolve('work/hosted-ui-'+Date.now()),dataDir=path.join(dir,'data'),shots=path.resolve('work/screenshots');
await fs.mkdir(path.join(dataDir,'agent'),{recursive:true});await fs.mkdir(shots,{recursive:true});
const provider=await mockProvider();provider.setDelay(30);provider.setFragmentTools(true);
await fs.writeFile(path.join(dataDir,'agent','models.json'),JSON.stringify({providers:{openai:{baseUrl:provider.url,models:[testModel]}}}));
const originalFetch=globalThis.fetch;
globalThis.fetch=(url,opts)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response(JSON.stringify({data:[{id:'bolt-test'}]}),{headers:{'Content-Type':'application/json'}})):originalFetch(url,opts);
await writeLogin(dataDir,{username:'tester',password:'fixture password'});
const start=async()=>{const hosted=await createHosted({hosts:['127.0.0.1'],projectsDir:path.join(dir,'projects'),dataDir,chromium:findChromium()});return startServer({port:Number(start.port)||0,dataDir,hosted,autoStartUpdates:false});};
let server=await start();start.port=new URL(server.url).port;
const browser=await chromium.launch(process.env.JOLT_CHECK_CHANNEL?{channel:process.env.JOLT_CHECK_CHANNEL}:{});
const errors=[];
const device=async options=>{const context=await browser.newContext(options),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error'&&!/status of (401|409)|WebSocket|ERR_CONNECTION/.test(m.text()))errors.push(m.text());});return {context,page};};
const login=async page=>{await page.goto(server.url);await expect(page).toHaveURL(/\/login$/);await page.fill('#username','tester');await page.fill('#password','fixture password');await page.click('#submit');await expect(page.locator('#server-files')).toBeAttached();};
const fits=async(page,what)=>{const wide=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);if(wide>0)throw new Error(`${what} is ${wide}px wider than the screen`);};
try{
  const laptop=await device({viewport:{width:1360,height:850}});let page=laptop.page;
  await page.goto(server.url);await page.fill('#username','tester');await page.fill('#password','not it at all');await page.click('#submit');await expect(page.locator('#message')).toContainText('not right');
  await login(page);
  await page.click('#settings');await page.selectOption('#provider','openai');await page.fill('#api-key','sk-test-not-real');await page.click('#connect-button');await expect(page.locator('#model')).toHaveValue('bolt-test');
  // Make a project folder with the server's folder picker.
  await page.click('#add-project');await page.click('#browse');await page.click('#server-new-folder');await page.fill('#server-folder-name','snake');await page.click('#server-folder-form button');
  await expect(page.locator('#server-path')).toContainText('snake');
  await page.setInputFiles('#server-file-input',{name:'notes.txt',mimeType:'text/plain',buffer:Buffer.from('hello')});await expect(page.locator('#server-list')).toContainText('notes.txt');
  await page.screenshot({path:path.join(shots,'hosted-files.png')});
  await page.click('#server-choose');await expect(page.locator('#project-name')).toHaveValue('snake');await page.click('#project-form .primary');
  await expect(page.locator('#projects')).toContainText('snake');
  await page.selectOption('#permission','bypass');await expect(page.locator('#toast')).toContainText('Bypass');
  // Watch the file being written.
  const game='<!doctype html><title>Snake</title><h1 id="t">Snake</h1><script>localStorage.setItem("best","7");document.querySelector("#t").textContent="Best "+localStorage.getItem("best");</script>'+'\n<!-- filler line so the file takes a while to stream -->'.repeat(90);
  provider.tool('write',{path:'index.html',content:game});
  await page.fill('#prompt','Build a small snake game');await page.click('#send');
  await expect(page.locator('#messages')).toContainText('localStorage.setItem',{timeout:20000});
  if(await fs.stat(path.join(dir,'projects','snake','index.html')).catch(()=>null))throw new Error('The file was already written, so nothing was shown live.');
  await page.screenshot({path:path.join(shots,'hosted-live.png')});
  await page.close();
  // Another device, while the work goes on.
  const phone=await device({viewport:{width:390,height:844},isMobile:true,hasTouch:true,deviceScaleFactor:2});const mobile=phone.page;
  await login(mobile);
  await expect(mobile.locator('#send')).toHaveClass(/running/,{timeout:15000});await expect(mobile.locator('#messages')).toContainText('Build a small snake game');
  await expect(mobile.locator('#messages')).toContainText('filler line');await fits(mobile,'The chat');
  await mobile.screenshot({path:path.join(shots,'hosted-phone.png')});
  // The row under the message box stays on screen: in portrait, after turning the phone, and above an iPhone keyboard.
  // Installed apps can start with a wrong dvh or safe area, so the page must not depend on either.
  assert.ok(!(await mobile.locator('meta[name=viewport]').getAttribute('content')).includes('viewport-fit'));
  const row=()=>mobile.evaluate(()=>{const at=q=>document.querySelector(q).getBoundingClientRect();return {screen:innerHeight,body:at('body').bottom,permission:at('#permission').bottom,workers:at('#workers-button').bottom,web:at('#web-tools').bottom,position:getComputedStyle(document.body).position};});
  const onScreen=async(limit)=>{const r=await row(),end=limit??r.screen;assert.equal(r.position,'fixed');assert.equal(Math.round(r.body),end);for(const k of ['permission','workers','web'])assert.ok(r[k]>0&&r[k]<=end,k+' is off screen: '+JSON.stringify(r));};
  await onScreen();await mobile.setViewportSize({width:844,height:390});await onScreen();await mobile.setViewportSize({width:390,height:844});await onScreen();
  const keyboard=height=>mobile.evaluate(height=>{if(height)Object.defineProperty(visualViewport,'height',{value:height,configurable:true});else delete visualViewport.height;visualViewport.dispatchEvent(new Event('resize'));},height);
  await keyboard(500);await onScreen(500);await keyboard(0);await onScreen();
  await expect(mobile.locator('#send')).not.toHaveClass(/running/,{timeout:40000});
  await mobile.click('#toggle-inspector');await fits(mobile,'The side panel');
  assert.equal(await mobile.evaluate(()=>Math.round(document.querySelector('#work-panel').getBoundingClientRect().bottom)),844);
  const href=await mobile.locator('#inspector-files .file-links a',{hasText:'Preview'}).getAttribute('href');
  await mobile.screenshot({path:path.join(shots,'hosted-phone-files.png')});
  const preview=await phone.context.newPage();await preview.goto(server.url+href);await expect(preview.locator('#t')).toHaveText('Best 7');
  // The previewed page cannot reach the app.
  const reach=await preview.evaluate(async url=>{const tries=[];for(const route of ['/api/config','/bootstrap.js','/'])tries.push(await fetch(url+route,{credentials:'include'}).then(r=>r.text(),()=>'blocked'));
    const script=await new Promise(done=>{const s=document.createElement('script');s.src=url+'/bootstrap.js';s.onload=()=>done(window.BOLT_TOKEN||'loaded');s.onerror=()=>done('blocked');document.body.append(s);});return [...tries,script,document.cookie];},server.url);
  if(reach.slice(0,4).some(x=>x!=='blocked')||reach[4])throw new Error('Preview reached the app: '+JSON.stringify(reach));
  await preview.close();
  for(const tab of ['changes','git','terminal']){await mobile.click('#panel-'+tab);await fits(mobile,tab);}
  await mobile.fill('#terminal-command','echo from-the-phone');await mobile.press('#terminal-command','Enter');await expect(mobile.locator('#terminal-output')).toContainText('from-the-phone');
  await mobile.click('#panel-changes');await mobile.screenshot({path:path.join(shots,'hosted-phone-changes.png')});
  await mobile.locator('#changes-list button',{hasText:/undo/i}).first().click();await mobile.click('#undo-confirm');
  await expect.poll(()=>fs.stat(path.join(dir,'projects','snake','index.html')).then(()=>true,()=>false)).toBe(false);
  await mobile.click('#close-inspector');
  // One tap opens the menu each time, whether its button or a tap beside it closed it.
  const menu=mobile.locator('#sidebar');
  for(let i=0;i<2;i++){
    await mobile.tap('#mobile-sidebar');await expect(menu).toBeInViewport();await mobile.tap('#collapse');await expect(menu).not.toBeVisible();
    await mobile.tap('#mobile-sidebar');await expect(menu).toBeInViewport();await mobile.touchscreen.tap(350,780);await expect(menu).not.toBeVisible();
  }
  // The tap that closes the menu does not also press what is under it.
  assert.equal(await mobile.evaluate(()=>document.activeElement?.id==='prompt'),false);
  await mobile.click('#mobile-sidebar');await expect(mobile.locator('#logout')).toBeInViewport();await mobile.screenshot({path:path.join(shots,'hosted-phone-sidebar.png')});
  await mobile.click('#server-files');await fits(mobile,'Server files');await mobile.screenshot({path:path.join(shots,'hosted-phone-picker.png')});await mobile.click('#server-files-close');
  // The server browser: typing with the mouse and keyboard, the console, and the same page on the phone.
  const site=createServer((_req,res)=>res.setHeader('Content-Type','text/html').end('<title>Site</title><meta name="viewport" content="width=device-width"><body style="margin:0;background:#c22"><button style="position:fixed;left:0;top:0;width:200px;height:120px" onclick="document.title=\'Pressed\'">Press</button><textarea style="position:fixed;left:0;top:150px;width:200px;height:100px" oninput="document.title=\'Typed \'+this.value"></textarea><script>console.error("a test problem");addEventListener("touchstart",()=>{document.body.style.background="#2c2"})</script>'));
  await new Promise(r=>site.listen(0,'127.0.0.1',r));const siteUrl='http://127.0.0.1:'+site.address().port+'/';
  page=await laptop.context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url);await page.evaluate(()=>document.body.classList.contains('inspector-open')||document.querySelector('#toggle-inspector').click());
  const color=target=>target.locator('.browser-screen').evaluate(c=>[...c.getContext('2d').getImageData(Math.round(c.width*.9),Math.round(c.height*.9),1,1).data].slice(0,3));
  await page.click('#panel-browser');await page.fill('#browser-address',siteUrl);await page.press('#browser-address','Enter');
  await expect(page.locator('.browser-tab.active')).toContainText('Site',{timeout:20000});
  await expect.poll(async()=>(await color(page))[0],{timeout:15000}).toBeGreaterThan(150);
  await page.locator('.browser-screen').click({position:{x:80,y:60}});await expect(page.locator('.browser-tab.active')).toContainText('Pressed');
  await page.locator('.browser-screen').click({position:{x:80,y:200}});await page.keyboard.type('Hello wasd');await page.keyboard.press('Backspace');await expect(page.locator('.browser-tab.active')).toContainText('Typed Hello was');
  await page.click('#browser-devtools');await expect(page.locator('#browser-console')).toContainText('a test problem');await page.screenshot({path:path.join(shots,'hosted-browser-console.png')});await page.click('#browser-console button');
  await expect(page.locator('#browser-console')).toBeHidden();await page.screenshot({path:path.join(shots,'hosted-browser.png')});await page.close();
  await mobile.click('#toggle-inspector');await mobile.click('#panel-browser');await fits(mobile,'The browser');
  await expect.poll(async()=>(await color(mobile))[0],{timeout:15000}).toBeGreaterThan(150);
  await mobile.locator('.browser-screen').tap({position:{x:300,y:400}});await expect.poll(async()=>(await color(mobile))[1],{timeout:15000}).toBeGreaterThan(150);
  await mobile.screenshot({path:path.join(shots,'hosted-phone-browser.png')});await mobile.click('#panel-files');await mobile.click('#close-inspector');site.close();
  // Both devices see a message sent from one of them.
  page=await laptop.context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url);await expect(page.locator('#messages')).toContainText('Build a small snake game');
  await mobile.fill('#prompt','Sent from the phone');await mobile.click('#send');
  await expect(page.locator('.message.user',{hasText:'Sent from the phone'})).toHaveCount(1,{timeout:15000});await expect(mobile.locator('.message.user',{hasText:'Sent from the phone'})).toHaveCount(1);
  await expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});await expect(page.locator('#messages')).toContainText('Your workspace is ready');
  // A message sent while the agent works shows once on both devices, and the phone has room for its buttons.
  provider.setDelay(90);await page.fill('#prompt','Work on this');await page.click('#send');await expect(mobile.locator('#send')).toHaveClass(/running/,{timeout:15000});
  await mobile.fill('#prompt','Steered from the phone');await expect(mobile.locator('#steer')).toBeVisible();
  assert.ok(await mobile.evaluate(()=>{const r=document.querySelector('#steer').getBoundingClientRect();const left=[...document.querySelectorAll('.controls-left>*')].map(el=>el.getBoundingClientRect().right);return Math.max(...left)<=document.querySelector('#send-next').getBoundingClientRect().left&&r.right<=innerWidth&&document.documentElement.scrollWidth<=innerWidth;}),'The send buttons fit on a phone');
  await mobile.screenshot({path:path.resolve('work/screenshots/steering-phone.png')});await mobile.click('#steer');
  await expect(page.locator('.waiting-message')).toHaveCount(1);await expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:40000});
  for(const view of [page,mobile]){await expect(view.locator('.message.user',{hasText:'Steered from the phone'})).toHaveCount(1);await expect(view.locator('.message.user',{hasText:'Work on this'})).toHaveCount(1);await expect(view.locator('.waiting-message')).toHaveCount(0);}
  // The agent is told to test the pages it builds, and opens one in the server browser.
  await fs.writeFile(path.join(dir,'projects','snake','check.html'),'<title>Built page</title><h1>Built by the agent</h1><script>brokenCall()</script>');
  provider.tool('browser_open',{url:path.join(dir,'projects','snake','check.html')});await page.click('#panel-files');await page.fill('#prompt','Check the page');await page.click('#send');
  await expect(page.locator('.browser-tab.active')).toContainText('Built page',{timeout:20000});await expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  const sent=JSON.stringify(provider.requests.at(-1));
  await expect.poll(()=>page.locator('.browser-screen').evaluate(c=>c.width>300&&c.getContext('2d').getImageData(c.width-5,c.height-5,1,1).data[0]),{timeout:15000}).toBe(255);
  for(const text of ['test it before you say it is done','Built by the agent','brokenCall is not defined'])if(!sent.includes(text))throw new Error('The model did not get: '+text);
  // A lost connection comes back by itself, with the unsent text kept.
  await mobile.fill('#prompt','unsent draft');
  await phone.context.setOffline(true);for(const socket of server.sockets())socket.terminate();await expect(mobile.locator('#status')).toContainText('Reconnecting',{timeout:15000,useInnerText:false});
  await phone.context.setOffline(false);await expect(mobile.locator('#status')).toContainText('connected',{timeout:30000,useInnerText:false});await expect(mobile.locator('#prompt')).toHaveValue('unsent draft');
  // Installable, and without the server it shows the offline page. Only that page is stored on the device.
  const app=await laptop.context.newPage();await app.goto(server.url);await app.evaluate(()=>navigator.serviceWorker.ready);
  const cdp=await laptop.context.newCDPSession(app),{installabilityErrors}=await cdp.send('Page.getInstallabilityErrors');const blocking=installabilityErrors.filter(e=>e.errorId!=='in-incognito');if(blocking.length)throw new Error('Not installable: '+JSON.stringify(blocking));
  await app.reload();
  const stored=await app.evaluate(async()=>(await Promise.all((await caches.keys()).map(async n=>(await (await caches.open(n)).keys()).map(r=>new URL(r.url).pathname)))).flat());if(stored.join()!=='/offline.html')throw new Error('Stored on the device: '+stored);
  // A restart ends the session, locks the keys, and asks for the login again.
  server.close();await new Promise(r=>setTimeout(r,2500));
  await app.goto(server.url);await expect(app.locator('h1')).toContainText('reach JoltDesk');await app.screenshot({path:path.join(shots,'hosted-offline.png')});
  server=await start();await app.click('a');await expect(app).toHaveURL(/\/login$/);await app.close();
  await expect(mobile).toHaveURL(/\/login$/,{timeout:40000});await mobile.screenshot({path:path.join(shots,'hosted-login.png')});await login(mobile);
  await expect(mobile.locator('#messages')).toContainText('Sent from the phone',{timeout:20000});
  await mobile.click('#mobile-sidebar');await mobile.click('#logout');await expect(mobile).toHaveURL(/\/login$/);
  if(errors.length)throw new Error('Page errors: '+errors.join(' | '));
  console.log('Hosted browser check passed');
}catch(error){for(const c of browser.contexts())for(const p of c.pages())console.error('At failure:',p.url(),(await p.locator('body').innerText().catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));if(errors.length)console.error(errors.join(' | '));throw error;
}finally{await browser.close();server.close();provider.close();globalThis.fetch=originalFetch;}
process.exit();
