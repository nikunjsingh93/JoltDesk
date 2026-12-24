// Songs from the chat's own server play in the reply, and drawing the reply again never disturbs one that plays.
import {_electron,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {startServer} from '../server.mjs';
import {pictureServer,GOOD,SECOND,MISSING,BROKEN} from './picture-server.mjs';

const dir=path.resolve('work/songs-ui-'+Date.now()),shots=path.resolve('work/screenshots');await fs.mkdir(dir,{recursive:true});await fs.mkdir(shots,{recursive:true});
const a16=await pictureServer(),foreignRequests=[];
const foreign=createServer((req,res)=>{foreignRequests.push(req.url);res.writeHead(200,{'Content-Type':'audio/mpeg'}).end(a16.state.song);});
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
  // The sound lives outside the page's elements, so keep hold of what the page creates.
  await page.addInitScript(()=>{
    const Real=window.Audio,revoke=URL.revokeObjectURL.bind(URL);window.sounds=[];window.revoked=[];
    window.Audio=function(){const audio=new Real();audio.log=[];for(const name of ['play','pause','emptied','seeking'])audio.addEventListener(name,()=>audio.log.push(name));window.sounds.push(audio);return audio;};
    URL.revokeObjectURL=url=>{window.revoked.push(url);revoke(url);};
  });
  await page.reload();
  const send=async text=>{await page.locator('#prompt').fill(text);await page.locator('#send').click();};
  const done=()=>expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  const newChat=async()=>{await page.locator('#add-conversation').click();await expect(page.locator('.message')).toHaveCount(0);await expect(page.locator('#status')).toHaveText('Pi-Bolt connected');};
  const reply=page.locator('.message.assistant').last(),player=reply.locator('.server-song'),play=player.locator('.song-play'),seek=player.getByRole('slider',{name:'Position in the song'}),time=player.locator('.song-time');
  const sound=i=>page.evaluate(i=>{const a=window.sounds.at(i);return {paused:a.paused,at:a.currentTime,log:a.log,src:a.src,url:a.currentSrc};},i);
  await newChat();

  // The progress bar.
  a16.state.first='Writing the song.\n';a16.state.answer=a16.songLink(GOOD);
  let next;const step=()=>new Promise(r=>{next=r;});
  a16.state.progress=async report=>{await step();for(const line of ['Making the song.\n','Step 3 of 10, about 45 s left\n','Step 9 of 10, about 4 s left\n']){report(line);await step();}};
  const bar=reply.locator('.picture-progress'),shows=async(percent,...texts)=>{await expect(bar.locator('span')).toHaveText(texts,{timeout:20000});await expect(bar.getByRole('progressbar',{name:'Song progress'})).toHaveAttribute('aria-valuenow',String(percent));};
  await send('Show the progress');await shows(0,'Writing the lyrics','');
  next();await shows(0,'Starting','');next();await shows(30,'Step 3 of 10','about 45 s left');next();await shows(90,'Step 9 of 10','about 4 s left');
  next();await expect(play).toBeVisible({timeout:20000});await expect(bar).toHaveCount(0);await done();
  assert.ok((await sound(-1)).paused,'no autoplay');
  a16.state.progress=null;a16.state.first='Making the song.\n';await newChat();a16.songs.length=0;

  // Loading, then played from the keyboard while the reply is still streaming.
  let arrive;a16.state.hold=new Promise(r=>{arrive=r;});a16.state.answer=a16.songLink(GOOD,{host:foreignUrl});a16.state.tail=Array.from({length:50},(_,i)=>` word${i}`);
  await send('Write a ballad');
  await expect(player).toHaveText('Loading song…',{timeout:20000});arrive();a16.state.hold=null;
  await expect(play).toHaveAccessibleName('Play song');await expect(time).toHaveText('0:00 / 2:10');await expect(page.locator('#send')).toHaveClass(/running/);
  await player.evaluate(node=>{window.playerNode=node;});
  await play.focus();await page.keyboard.press('Enter');await expect(play).toHaveAccessibleName('Pause song');
  await expect(page.locator('#send')).toHaveClass(/running/);
  await done();await expect(reply).toContainText('word49');
  let now=await sound(-1);assert.ok(!now.paused&&now.at>1,JSON.stringify(now));assert.deepEqual(now.log.filter(x=>x!=='emptied'),['play']);
  assert.equal(a16.songs.length,1);assert.ok(await page.evaluate(()=>window.playerNode.isConnected&&window.playerNode.contains(document.activeElement)),'the player kept its place and focus');

  // The lyrics keep their lines, and tags are plain text.
  const verse=reply.locator('p',{hasText:'[Verse 1]'});assert.equal(await verse.evaluate(p=>p.innerText),'[Verse 1]\nThe lamps go by\nThe rails still sing');assert.equal(await verse.locator('a').count(),0);

  // Seeking with keys and with the mouse, while it plays and while it is paused.
  await page.keyboard.press('Tab');await expect(seek).toBeFocused();await page.keyboard.press('End');
  await expect.poll(async()=>(await sound(-1)).at).toBeGreaterThanOrEqual(130);await expect(play).toHaveAccessibleName('Play song');
  await page.keyboard.press('Home');await expect(time).toHaveText('0:00 / 2:10');
  for(let i=0;i<3;i++)await page.keyboard.press('ArrowRight');await expect(time).toHaveText('0:03 / 2:10');await expect(seek).toHaveAttribute('aria-valuetext','0:03 of 2:10');
  const track=await seek.boundingBox();await page.mouse.click(track.x+track.width/2,track.y+track.height/2);
  await expect.poll(async()=>Math.abs((await sound(-1)).at-65)<3).toBe(true);assert.ok((await sound(-1)).paused);
  await page.screenshot({path:path.join(shots,'song-reply.png')});

  // Saved under its title, byte for byte.
  const save=async(button,name)=>{
    const file=path.join(dir,name);
    await app.evaluate(({session},file)=>{global.savedState=null;session.defaultSession.once('will-download',(_e,item)=>{global.savedName=item.getFilename();item.setSavePath(file);item.once('done',(_e,state)=>{global.savedState=state;});});},file);
    await button.click();await expect.poll(()=>app.evaluate(()=>global.savedState)).toBe('completed');assert.equal(await app.evaluate(()=>global.savedName),name);return fs.readFile(file);
  };
  assert.ok((await save(player.getByRole('button',{name:'Save'}),'Slow Night Train.mp3')).equals(a16.state.song));

  // A second song without title or lyrics. Starting one pauses the other.
  a16.state.tail=null;a16.state.answer=a16.songLink(SECOND,{title:'',lyrics:false});
  await play.click();await send('Now an instrumental');await expect(page.locator('.server-song')).toHaveCount(2,{timeout:20000});await done();await expect(time).toHaveText('0:00 / 0:20');
  assert.ok(!(await sound(-2)).paused,'the first song played on while the next reply arrived');
  await play.click();await expect(play).toHaveAccessibleName('Pause song');await expect(page.locator('.song-play').first()).toHaveAccessibleName('Play song');assert.ok((await sound(-2)).paused);
  await save(player.getByRole('button',{name:'Save'}),`song-${SECOND.slice(0,8)}.mp3`);

  // It plays on while another chat is open, and coming back finds the same sound.
  const {url}=await sound(-1),count=await page.evaluate(()=>window.sounds.length);
  await newChat();assert.ok(!(await sound(-1)).paused);assert.ok(!await page.evaluate(url=>window.revoked.includes(url),url),'a playing song is not released');
  assert.equal(await page.evaluate(()=>window.sounds.at(-2).currentTime),0);assert.ok(await page.evaluate(()=>window.revoked.length>=1),'the paused song of the closed chat is released');
  await page.locator('.open-chat',{hasText:'Write a ballad'}).click();await expect(play).toHaveAccessibleName('Pause song');
  assert.equal((await page.evaluate(url=>window.sounds.filter(a=>a.currentSrc===url&&!a.paused).length,url)),1);
  await expect(page.locator('.song-play')).toHaveCount(2);assert.equal(await page.evaluate(()=>window.sounds.length),count+1,'only the released song is loaded again');
  await play.click();await newChat();await expect.poll(()=>page.evaluate(url=>window.revoked.includes(url),url)).toBe(true);
  // A deleted chat stops.
  await page.locator('.open-chat',{hasText:'Write a ballad'}).click();await expect(play).toBeVisible({timeout:20000});await play.click();await expect(play).toHaveAccessibleName('Pause song');
  await page.screenshot({path:path.join(shots,'song-two.png')});
  await newChat();assert.equal(await page.evaluate(()=>window.sounds.filter(a=>!a.paused).length),1);
  const row=page.locator('.chat-row',{hasText:'Write a ballad'});await row.locator('.chat-actions').click();await page.locator('#chat-menu').getByRole('menuitem',{name:/Delete/}).or(page.locator('#chat-menu button',{hasText:'Delete'})).first().click();await page.locator('#confirm-delete-chat').click();
  await expect(row).toHaveCount(0);await expect.poll(()=>page.evaluate(()=>window.sounds.filter(a=>!a.paused).length)).toBe(0);

  // Other links stay links, and nothing loads from another address.
  const near=[`${foreignUrl}/audio/${GOOD.toUpperCase()}.mp3`,`${foreignUrl}/audio/${GOOD}.mp3?x=1`,`${foreignUrl}/audio/${GOOD}.wav`,`${foreignUrl}/song.mp3`];
  a16.state.answer=near.map((href,i)=>`[link ${i}](${href})`).join(' ')+` <audio src="${foreignUrl}/raw.mp3" autoplay controls></audio>\n\nNothing to hear`;
  await send('Show other links');await expect(reply).toContainText('Nothing to hear',{timeout:20000});await done();
  assert.deepEqual(await reply.locator('.answer-markdown a').evaluateAll(links=>links.map(a=>a.getAttribute('href'))),near);assert.equal(await player.count(),0);
  const policy=(await fetch(server.url)).headers.get('content-security-policy');assert.match(policy,/; media-src 'self' blob:;/);assert.match(policy,/img-src 'self' data:;/);

  // Gone from the server, then there again; and a damaged file.
  a16.state.answer=a16.songLink(MISSING);await send('Something lost');await expect(player).toContainText('no longer on the server',{timeout:20000});await done();
  const tries=a16.songs.length;await player.getByRole('button',{name:'Try again'}).click();await expect.poll(()=>a16.songs.length).toBe(tries+1);await expect(player).toContainText('no longer on the server');
  await page.screenshot({path:path.join(shots,'song-missing.png')});
  a16.state.answer=a16.songLink(BROKEN);await send('Something broken');await expect(player).toContainText('damaged and cannot be played',{timeout:20000});await done();
  assert.deepEqual(foreignRequests,[]);
  if(errors.length)throw new Error(errors.join('\n'));
  console.log('SONGS UI PASS: the progress bar follows the lines; a song plays while its reply streams, seeks, saves under its title and plays on across chats; starting one pauses the other; other links stay links.');
}finally{await app?.close();server?.close();a16.close();foreign.close();}
