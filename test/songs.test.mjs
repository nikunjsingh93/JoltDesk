import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {WebSocket} from 'ws';
import {marked} from 'marked';
import {startServer} from '../server.mjs';
import {createHosted} from '../hosted.mjs';
import {writeLogin} from '../hosted-auth.mjs';
import {fetchSong} from '../connections.mjs';
import {pictureProgress,pictureRenderer} from '../public/pictures.mjs';
import {songId,songRenderer,songFile,clock} from '../public/songs.mjs';
import {pictureServer,GOOD,MISSING,REDIRECT,HTML,FAKE,HUGE,ENDLESS,SECOND,CUT} from './picture-server.mjs';

const client=server=>async(route,body,headers={})=>fetch(server.url+'/api'+route,{method:body?'POST':'GET',headers:{'X-Bolt-Token':server.token,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
const connect=async(call,url)=>{const r=await call('/connect',{provider:'local',name:'a16',baseUrl:url,profile:'generic',maxTokens:'auto',key:'private-key'});assert.equal(r.status,200,await r.text());};

test('only links whose path is exactly /audio/<32 lowercase hex>.mp3 count as songs',()=>{
  assert.equal(songId(`http://192.0.2.1:8080/audio/${GOOD}.mp3`),GOOD);
  assert.equal(songId(`https://any.example/audio/${GOOD}.mp3`),GOOD);
  for(const href of ['https://foreign.example/song.mp3',`http://h/audio/${GOOD.toUpperCase()}.mp3`,`http://h/audio/${GOOD}0.mp3`,`http://h/audio/${GOOD.slice(1)}.mp3`,`http://h/x/audio/${GOOD}.mp3`,`http://h/x/../audio/${GOOD}.mp3`,`http://h/images/${GOOD}.mp3`,
    `http://h/audio/${GOOD}.mp3?track=1`,`http://h/audio/${GOOD}.mp3#t=5`,`http://h/audio/${GOOD}.wav`,`http://h/audio/${GOOD}.MP3`,`http://h/audio/${GOOD}`,`http://user@h/audio/${GOOD}.mp3`,`http:///audio/${GOOD}.mp3`,`/audio/${GOOD}.mp3`,`//h/audio/${GOOD}.mp3`,`file:///audio/${GOOD}.mp3`,`javascript:/audio/${GOOD}.mp3`,'',null,undefined])assert.equal(songId(href),null,String(href));
});

test('a song link becomes a player, and other links and the lyrics stay as they are',()=>{
  const html=text=>marked.parse(text,{renderer:songRenderer(pictureRenderer(marked))});
  assert.equal(html(`[song](http://h/audio/${GOOD}.mp3)`),`<p><span class="server-song" data-song="${GOOD}"></span></p>\n`);
  assert.equal(html(`[song](http://h/audio/${GOOD}.wav)`),`<p><a href="http://h/audio/${GOOD}.wav">song</a></p>\n`);
  assert.match(html(`![picture](http://h/images/${GOOD}.png)`),/server-picture/);
  assert.equal(html('[Verse 1]  \nThe lamps go by  \nThe rails still sing'),'<p>[Verse 1]<br>The lamps go by<br>The rails still sing</p>\n');
});

test('saved songs are named after the title',()=>{
  assert.equal(songFile('Night Train',GOOD),'Night Train.mp3');
  assert.equal(songFile(' Slow: Night/Train? ',GOOD),'Slow Night Train.mp3');
  assert.equal(songFile('Нощен влак',GOOD),'Нощен влак.mp3');
  for(const title of ['',null,'...','/'])assert.equal(songFile(title,GOOD),`song-${GOOD.slice(0,8)}.mp3`);
  assert.equal(songFile('a'.repeat(300),GOOD).length,104);
  assert.deepEqual([0,9.9,72,130,NaN].map(clock),['0:00','0:09','1:12','2:10','0:00']);
});

test('song progress is read from the lines of a live reply',()=>{
  const at=(thinking,extra={})=>pictureProgress({live:true,content:[{type:'thinking',thinking}],...extra}),song=(fraction,label,left='')=>({fraction,label,left,song:true});
  assert.deepEqual(at('Writing the song.'),song(0,'Writing the lyrics'));
  assert.deepEqual(at('Making the song.'),song(0,'Starting'));
  assert.deepEqual(at('Writing the song.\nMaking the song.\n'),song(0,'Starting'));
  assert.deepEqual(at('Writing the song.Making the song.Step 3 of 10'),song(.3,'Step 3 of 10'));
  assert.deepEqual(at('Writing the song.\nMaking the song.\nStep 3 of 10, about 45 s left\n'),song(.3,'Step 3 of 10','about 45 s left'));
  // Steps can skip.
  assert.deepEqual(at('Making the song.\nStep 3 of 10, about 45 s left\nStep 9 of 10, about 4 s left'),song(.9,'Step 9 of 10','about 4 s left'));
  assert.deepEqual(at('Making the song.\nStep 10 of 10'),song(1,'Finishing'));
  // Ordinary thinking about songs has no bar.
  for(const text of ['Writing the song needs a plan.\nStep 2 of 4','Writing a song about the sea.\nStep 1 of 3','I am making the song.\nStep 1 of 3','Making the songs.\nStep 1 of 3','Writing the song'])assert.equal(at(text),null,text);
  assert.equal(at('Making the song.\nStep 1 of 10',{live:false}),null);
  assert.equal(pictureProgress({live:true,content:[{type:'thinking',thinking:'Making the song.'},{type:'text',text:'[song]'}]}),null);
});

test('the song route returns only MP3 files from the chat’s own server',async()=>{
  const a16=await pictureServer();let server;
  try{
    server=await startServer({dataDir:path.resolve('work/songs-route-'+Date.now()),autoStartUpdates:false});
    const call=client(server);await connect(call,a16.url);
    const chat=await (await call('/chats',{})).json(),get=id=>call(`/chats/${chat.id}/songs/${id}`),message=async id=>(await (await get(id)).json()).error;
    const good=await get(GOOD);
    assert.equal(good.status,200);assert.equal(good.headers.get('content-type'),'audio/mpeg');assert.equal(good.headers.get('x-content-type-options'),'nosniff');assert.equal(good.headers.get('cache-control'),'no-store');
    assert.ok(Buffer.from(await good.arrayBuffer()).equals(a16.state.song));
    // The root of the server, not /v1, and without the API key.
    assert.deepEqual(a16.songs,[{url:`/audio/${GOOD}.mp3`,authorization:undefined}]);
    assert.equal((await get(SECOND)).status,200,'a file that starts with an ID3 tag');
    const missing=await get(MISSING);assert.equal(missing.status,404);assert.match((await missing.json()).error,/song is no longer on the server/);
    const before=a16.songs.length;
    assert.equal((await get(REDIRECT)).status,502);assert.equal(a16.songs.length,before+1,'the redirect was not followed');
    for(const id of [HTML,FAKE])assert.match(await message(id),/other than an MP3/);
    for(const id of [HUGE,ENDLESS])assert.match(await message(id),/larger than 30 MB/);
    assert.match(await message(CUT),/not received completely/);
    const asked=a16.songs.length;
    for(const id of [GOOD.toUpperCase(),GOOD+'0','..%2f..%2fv1%2fmodels',encodeURIComponent('http://foreign.example/x.mp3')])assert.equal((await get(id)).status,400,id);
    assert.equal(a16.songs.length,asked);
    assert.equal((await call(`/chats/none/songs/${GOOD}`)).status,404);
    assert.equal((await fetch(`${server.url}/api/chats/${chat.id}/songs/${GOOD}`)).status,403);
    a16.close();assert.equal((await get(GOOD)).status,502);
  }finally{server?.close();a16.close();}
  await assert.rejects(fetchSong({provider:'openai'},GOOD),{status:404});
  const local={provider:'local',baseUrl:'http://127.0.0.1:1/v1'},sends=(bytes,type='audio/mpeg')=>({fetcher:async()=>new Response(Buffer.from(bytes),{headers:{'Content-Type':type}})});
  assert.equal((await fetchSong(local,GOOD,sends([0xff,0xf3,0x14,0xc4],'Audio/MPEG; x=1'))).length,4);
  // AAC, a reserved MPEG version, and an empty file are not MP3.
  for(const bytes of [[0xff,0xf1,0x50,0x80],[0xff,0xeb,0x14,0xc4],[0xff],[]])await assert.rejects(fetchSong(local,GOOD,sends(bytes)),/other than an MP3/);
  await assert.rejects(fetchSong(local,GOOD,{limit:3,...sends([0xff,0xfb,0x14,0xc4])}),/larger than/);
});

test('the song route works in hosted mode, behind the login',async()=>{
  const a16=await pictureServer(),dir=path.resolve('work/songs-hosted-'+Date.now()),dataDir=path.join(dir,'data');let server;
  try{
    await fs.mkdir(dataDir,{recursive:true});await writeLogin(dataDir,{username:'tester',password:'fixture password'});
    server=await startServer({dataDir,hosted:await createHosted({hosts:['jolt.test'],projectsDir:path.join(dir,'projects'),dataDir}),autoStartUpdates:false});
    const login=await fetch(server.url+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:server.url},body:JSON.stringify({username:'tester',password:'fixture password'})});
    const Cookie=login.headers.get('set-cookie').split(';')[0],plain=client(server),call=(route,body)=>plain(route,body,{Cookie,Origin:server.url});
    await connect(call,a16.url);const chat=await (await call('/chats',{})).json(),route=`/chats/${chat.id}/songs/${GOOD}`;
    assert.equal((await plain(route)).status,401);assert.equal(a16.songs.length,0);
    const good=await call(route);assert.equal(good.status,200);assert.equal(good.headers.get('content-type'),'audio/mpeg');
    const policy=good.headers.get('content-security-policy');assert.match(policy,/; media-src 'self' blob:;/);assert.match(policy,/img-src 'self' data:;/);
  }finally{server?.close();a16.close();}
});

test('the song reply goes back to the server as it was sent',async()=>{
  const a16=await pictureServer();a16.state.answer=a16.songLink(GOOD);a16.state.first='Making the song.\n';let server,ws;
  try{
    server=await startServer({dataDir:path.resolve('work/songs-chat-'+Date.now()),autoStartUpdates:false});
    const call=client(server);await connect(call,a16.url);const chat=await (await call('/chats',{})).json(),events=[];
    ws=new WebSocket(server.url.replace('http','ws')+`/stream?chat=${chat.id}&token=${server.token}`);ws.on('message',d=>events.push(JSON.parse(d)));await new Promise(r=>ws.once('open',r));
    for(const message of ['Write a ballad','make it slower']){
      const from=events.length;ws.send(JSON.stringify({type:'prompt',message,files:[]}));
      for(const until=Date.now()+30000;!events.slice(from).some(e=>e.type==='agent_settled');){assert.ok(Date.now()<until,'Reply timed out');await new Promise(r=>setTimeout(r,20));}
    }
    const sent=a16.requests.at(-1).messages.filter(m=>m.role==='assistant').map(m=>typeof m.content==='string'?m.content:m.content.map(c=>c.text||'').join(''));
    assert.deepEqual(sent,[a16.state.answer]);
    const history=await (await call(`/chats/${chat.id}/history`)).json();
    assert.equal(history.messages.findLast(m=>m.role==='assistant').content.find(c=>c.type==='text').text,a16.state.answer);
  }finally{ws?.close();server?.close();a16.close();}
});
