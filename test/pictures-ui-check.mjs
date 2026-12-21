// Pictures from the chat's own server are shown, while streaming and after reopening, and no other image loads.
import {_electron,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {startServer} from '../server.mjs';
import {pictureServer,GOOD,MISSING} from './picture-server.mjs';

const dir=path.resolve('work/pictures-ui-'+Date.now()),shots=path.resolve('work/screenshots');await fs.mkdir(dir,{recursive:true});await fs.mkdir(shots,{recursive:true});
const a16=await pictureServer(),foreignRequests=[];
const foreign=createServer((req,res)=>{foreignRequests.push(req.url);res.writeHead(200,{'Content-Type':'image/png'}).end(a16.state.picture);});
await new Promise(r=>foreign.listen(0,'127.0.0.1',r));const foreignUrl='http://127.0.0.1:'+foreign.address().port;
const packaged=!!process.env.BOLT_TEST_PACKAGED;
let server=packaged?null:await startServer({dataDir:dir,autoStartUpdates:false});
const env={...process.env,BOLT_TEST_URL:server?.url||'',BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;
let app;
try{
  const call=async(url,body)=>{const r=await fetch(server.url+'/api'+url,{method:'POST',headers:{'Content-Type':'application/json','X-Bolt-Token':server.token},body:JSON.stringify(body)});const data=await r.json();if(!r.ok)throw new Error(data.error);return data;};
  app=await _electron.launch(packaged?{executablePath:path.resolve(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked/JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});
  const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await expect(page).toHaveTitle('JoltDesk');
  if(packaged)server={...await page.evaluate(()=>({url:location.origin,token:window.BOLT_TOKEN})),close(){}};
  await call('/connect',{provider:'local',baseUrl:a16.url,profile:'generic',name:'a16',key:'',maxTokens:'auto'});
  await page.reload();
  const send=async text=>{await page.locator('#prompt').fill(text);await page.locator('#send').click();};
  const done=()=>expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  const reply=page.locator('.message.assistant').last(),picture=reply.locator('.server-picture img');
  await page.locator('#add-conversation').click();await expect(page.locator('#status')).toHaveText('Pi-Bolt connected');

  // The progress bar follows the step lines, also after reopening the chat, until the picture arrives.
  let next;const step=()=>new Promise(r=>{next=r;});
  a16.state.progress=async report=>{await step();for(const line of ['Step 1 of 4\n','Step 2 of 4, about 40 s left\n','Step 4 of 4\n']){report(line);await step();}};
  const bar=reply.locator('.picture-progress'),shows=async(percent,...texts)=>{await expect(bar.getByRole('progressbar')).toHaveAttribute('aria-valuenow',String(percent),{timeout:20000});await expect(bar.locator('span')).toHaveText(texts);};
  await send('Show the progress');await shows(0,'Starting','');
  next();await shows(25,'Step 1 of 4','');next();await shows(50,'Step 2 of 4','about 40 s left');
  await page.waitForTimeout(400);const track=await bar.getByRole('progressbar').boundingBox(),fill=await bar.locator('[role=progressbar]>div').boundingBox();assert.ok(Math.abs(fill.width/track.width-.5)<.02);
  await page.screenshot({path:path.join(shots,'picture-progress.png')});
  await page.reload();await page.locator('.open-chat',{hasText:'Show the progress'}).click();await shows(50,'Step 2 of 4','about 40 s left');
  next();await shows(100,'Finishing','');next();
  await expect(picture).toBeVisible({timeout:20000});await expect(bar).toHaveCount(0);await done();
  a16.state.progress=null;a16.images.length=0;
  await page.locator('#add-conversation').click();await expect(page.locator('.server-picture')).toHaveCount(0);await expect(page.locator('#status')).toHaveText('Pi-Bolt connected');

  // Shown while the reply is still streaming, loaded once, and not redrawn by later text.
  a16.state.answer=a16.link(GOOD,foreignUrl);a16.state.tail=Array.from({length:25},(_,i)=>` word${i}`);
  await send('Draw a lighthouse');
  await expect(picture).toBeVisible({timeout:20000});await expect(page.locator('#send')).toHaveClass(/running/);
  await expect.poll(()=>picture.evaluate(img=>img.naturalWidth)).toBe(1248);
  await picture.evaluate(img=>{img.closest('.server-picture').dataset.probe='1';window.pictureNode=img;});
  await done();await expect(reply).toContainText('word24');
  assert.equal(a16.images.length,1);
  assert.ok(await page.evaluate(()=>window.pictureNode.naturalWidth===1248));
  const box=await picture.boundingBox();assert.ok(box.width<=620&&box.width>300&&Math.abs(box.width/box.height-1.5)<.02,JSON.stringify(box));
  await page.screenshot({path:path.join(shots,'picture-reply.png')});

  // Enlarge, copy and save.
  await reply.locator('.picture-open').click();await expect(page.locator('#picture-dialog')).toBeVisible();
  assert.ok((await page.locator('#picture-dialog img').boundingBox()).width>box.width);
  await page.screenshot({path:path.join(shots,'picture-large.png')});
  await page.locator('#picture-dialog img').click();await expect(page.locator('#picture-dialog')).toBeHidden();
  // The system clipboard belongs to the user, so only the call is checked.
  await page.evaluate(()=>{navigator.clipboard.write=async items=>{window.copied=(await items[0].getType('image/png')).size;};});
  await reply.getByRole('button',{name:'Copy',exact:true}).click();await expect(page.locator('#toast')).toHaveText('Picture copied.');
  assert.equal(await page.evaluate(()=>window.copied),a16.state.picture.length);
  const file=path.join(dir,'saved.png');
  await app.evaluate(({session},file)=>{session.defaultSession.once('will-download',(_e,item)=>{global.savedName=item.getFilename();item.setSavePath(file);item.once('done',(_e,state)=>{global.savedState=state;});});},file);
  await reply.getByRole('button',{name:'Save',exact:true}).click();
  await expect.poll(()=>app.evaluate(()=>global.savedState)).toBe('completed');
  assert.equal(await app.evaluate(()=>global.savedName),`picture-${GOOD.slice(0,8)}.png`);assert.ok((await fs.readFile(file)).equals(a16.state.picture));

  // Other image addresses stay blocked, as Markdown and as HTML, next to a picture that is allowed.
  a16.state.tail=null;
  a16.state.answer=`![cat](${foreignUrl}/cat.png) <img src="${foreignUrl}/raw.png"> <img src="${foreignUrl}/images/${GOOD}.png"> ![query](${foreignUrl}/images/${GOOD}.png?x=1)\n\nNothing to see`;
  await send('Show a foreign image');await expect(reply).toContainText('Nothing to see',{timeout:20000});await done();
  assert.equal(await reply.locator('img,.server-picture').count(),0);
  assert.match(server.url,/^http/);assert.match((await fetch(server.url)).headers.get('content-security-policy'),/img-src 'self' data:;/);

  // A picture the server no longer has.
  a16.state.answer=a16.link(MISSING);
  await send('Draw something lost');await expect(reply.locator('.server-picture')).toContainText('no longer on the server',{timeout:20000});await done();
  await expect(reply).toContainText('FLUX.2 Klein');assert.equal(await reply.locator('img').count(),0);
  const tries=a16.images.length;await reply.getByRole('button',{name:'Try again'}).click();await expect.poll(()=>a16.images.length).toBe(tries+1);
  await expect(reply.locator('.server-picture')).toContainText('no longer on the server');
  await page.screenshot({path:path.join(shots,'picture-missing.png')});

  // Reopened, from a fresh window and by switching chats.
  await page.reload();await page.locator('.open-chat',{hasText:'Draw a lighthouse'}).click();
  const first=page.locator('.message.assistant').first().locator('.server-picture img');
  await expect(first).toBeVisible({timeout:20000});assert.equal(await first.evaluate(img=>img.decode().then(()=>img.naturalWidth)),1248);
  await expect(page.locator('.server-picture',{hasText:'no longer on the server'})).toHaveCount(1);
  await page.locator('#add-conversation').click();await expect(page.locator('.server-picture')).toHaveCount(0);
  await page.locator('.open-chat',{hasText:'Draw a lighthouse'}).click();await expect(first).toBeVisible();
  assert.deepEqual(foreignRequests,[]);
  if(errors.length)throw new Error(errors.join('\n'));
  console.log('PICTURES UI PASS: the progress bar follows the steps; a picture shows while streaming and after reopening, enlarges, copies and saves; foreign images never load and a missing one shows a message.');
}finally{await app?.close();server?.close();a16.close();foreign.close();}
