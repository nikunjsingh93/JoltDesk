// Browser check of hosted mode with the real engine: log in, watch a file being written,
// close the tab, come back on a phone-sized screen while it still runs, preview, undo, reconnect.
import { chromium, expect } from '@playwright/test';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHosted } from '../hosted.mjs';
import { writeLogin } from '../hosted-auth.mjs';
import { startServer } from '../server.mjs';
import { mockProvider, testModel } from './mock-provider.mjs';
const dir=path.resolve('work/hosted-ui-'+Date.now()),dataDir=path.join(dir,'data'),shots=path.resolve('work/screenshots');
await fs.mkdir(path.join(dataDir,'agent'),{recursive:true});await fs.mkdir(shots,{recursive:true});
const provider=await mockProvider();provider.setDelay(30);provider.setFragmentTools(true);
await fs.writeFile(path.join(dataDir,'agent','models.json'),JSON.stringify({providers:{openai:{baseUrl:provider.url,models:[testModel]}}}));
const originalFetch=globalThis.fetch;
globalThis.fetch=(url,opts)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response(JSON.stringify({data:[{id:'bolt-test'}]}),{headers:{'Content-Type':'application/json'}})):originalFetch(url,opts);
await writeLogin(dataDir,{username:'tester',password:'fixture password'});
const start=async()=>{const hosted=await createHosted({hosts:['127.0.0.1'],projectsDir:path.join(dir,'projects'),dataDir});return startServer({port:Number(start.port)||0,dataDir,hosted,autoStartUpdates:false});};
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
  await expect(mobile.locator('#send')).not.toHaveClass(/running/,{timeout:40000});
  await mobile.click('#toggle-inspector');await fits(mobile,'The side panel');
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
  await mobile.click('#mobile-sidebar');await expect(mobile.locator('#logout')).toBeInViewport();await mobile.screenshot({path:path.join(shots,'hosted-phone-sidebar.png')});
  await mobile.click('#server-files');await fits(mobile,'Server files');await mobile.screenshot({path:path.join(shots,'hosted-phone-picker.png')});await mobile.click('#server-files-close');
  // Both devices see a message sent from one of them.
  page=await laptop.context.newPage();page.on('pageerror',e=>errors.push(e.message));await page.goto(server.url);await expect(page.locator('#messages')).toContainText('Build a small snake game');
  await mobile.fill('#prompt','Sent from the phone');await mobile.click('#send');
  await expect(page.locator('.message.user',{hasText:'Sent from the phone'})).toHaveCount(1,{timeout:15000});await expect(mobile.locator('.message.user',{hasText:'Sent from the phone'})).toHaveCount(1);
  await expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});await expect(page.locator('#messages')).toContainText('Your workspace is ready');
  // A lost connection comes back by itself, with the unsent text kept.
  await mobile.fill('#prompt','unsent draft');
  await phone.context.setOffline(true);for(const socket of server.sockets())socket.terminate();await expect(mobile.locator('#status')).toContainText('Reconnecting',{timeout:15000,useInnerText:false});
  await phone.context.setOffline(false);await expect(mobile.locator('#status')).toContainText('connected',{timeout:30000,useInnerText:false});await expect(mobile.locator('#prompt')).toHaveValue('unsent draft');
  // A restart ends the session, locks the keys, and asks for the login again.
  server.close();await new Promise(r=>setTimeout(r,2500));server=await start();
  await expect(mobile).toHaveURL(/\/login$/,{timeout:40000});await mobile.screenshot({path:path.join(shots,'hosted-login.png')});await login(mobile);
  await expect(mobile.locator('#messages')).toContainText('Sent from the phone',{timeout:20000});
  await mobile.click('#mobile-sidebar');await mobile.click('#logout');await expect(mobile).toHaveURL(/\/login$/);
  if(errors.length)throw new Error('Page errors: '+errors.join(' | '));
  console.log('Hosted browser check passed');
}catch(error){for(const c of browser.contexts())for(const p of c.pages())console.error('At failure:',p.url(),(await p.locator('body').innerText().catch(()=>'')).slice(0,300).replace(/\n+/g,' | '));if(errors.length)console.error(errors.join(' | '));throw error;
}finally{await browser.close();server.close();provider.close();globalThis.fetch=originalFetch;}
process.exit();
