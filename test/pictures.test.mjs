import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {WebSocket} from 'ws';
import {startServer} from '../server.mjs';
import {createHosted} from '../hosted.mjs';
import {writeLogin} from '../hosted-auth.mjs';
import {fetchPicture} from '../connections.mjs';
import {pictureId,pictureProgress} from '../public/pictures.mjs';
import {pictureServer,GOOD,MISSING,REDIRECT,HTML,FAKE,HUGE,ENDLESS} from './picture-server.mjs';

const client=server=>async(route,body,headers={})=>fetch(server.url+'/api'+route,{method:body?'POST':'GET',headers:{'X-Bolt-Token':server.token,'Content-Type':'application/json',...headers},body:body?JSON.stringify(body):undefined});
const connect=async(call,url)=>{const r=await call('/connect',{provider:'local',name:'a16',baseUrl:url,profile:'generic',maxTokens:'auto',key:'private-key'});const config=await r.json();assert.equal(r.status,200,JSON.stringify(config));return config;};

test('only links whose path is exactly /images/<32 lowercase hex>.png count as pictures',()=>{
  assert.equal(pictureId(`http://192.0.2.1:8080/images/${GOOD}.png`),GOOD);
  assert.equal(pictureId(`https://any.example/images/${GOOD}.png`),GOOD);
  for(const href of ['https://foreign.example/cat.png',`http://h/images/${GOOD.toUpperCase()}.png`,`http://h/images/${GOOD}0.png`,`http://h/images/${GOOD.slice(1)}.png`,`http://h/x/images/${GOOD}.png`,`http://h/x/../images/${GOOD}.png`,
    `http://h/images/${GOOD}.png?track=1`,`http://h/images/${GOOD}.png#x`,`http://h/images/${GOOD}.jpg`,`http://user@h/images/${GOOD}.png`,`/images/${GOOD}.png`,`//h/images/${GOOD}.png`,`file:///images/${GOOD}.png`,`javascript:/images/${GOOD}.png`,`data:image/png;base64,AAAA`,'',null,undefined])assert.equal(pictureId(href),null,String(href));
});

test('picture progress is read from the step lines of a live reply',()=>{
  const at=(thinking,extra={})=>pictureProgress({live:true,content:[{type:'thinking',thinking}],...extra});
  assert.deepEqual(at('Making the picture.'),{fraction:0,label:'Starting',left:''});
  assert.deepEqual(at('Making the picture.\nStep 1 of 4'),{fraction:.25,label:'Step 1 of 4',left:''});
  assert.deepEqual(at('Making the picture.\nStep 1 of 4\nStep 2 of 4, about 40 s left\n'),{fraction:.5,label:'Step 2 of 4',left:'about 40 s left'});
  // An older time does not stay when the newest line has none.
  assert.equal(at('Step 2 of 4, about 40 s left\nStep 3 of 4').left,'');
  assert.deepEqual(at('Making the picture.Step 1 of 4Step 4 of 4'),{fraction:1,label:'Finishing',left:''});
  assert.deepEqual(at('Making the picture.\nStep 0 of 4'),{fraction:0,label:'Starting',left:''});
  // Ordinary thinking, finished replies and replies with an answer have no bar.
  for(const text of ['','I will plan this.\nStep 2 of 4','Step 2 of 4 is the hard one'])assert.equal(at(text),null,text);
  assert.equal(at('Step 1 of 4',{live:false}),null);
  assert.equal(pictureProgress({live:true,content:[{type:'thinking',thinking:'Step 4 of 4'},{type:'text',text:'![picture]'}]}),null);
});

test('the picture route returns only PNG pictures from the chat’s own server',async()=>{
  const a16=await pictureServer();let server;
  try{
    server=await startServer({dataDir:path.resolve('work/pictures-route-'+Date.now()),autoStartUpdates:false});
    const call=client(server);await connect(call,a16.url);
    const chat=await (await call('/chats',{})).json(),get=id=>call(`/chats/${chat.id}/pictures/${id}`);
    const good=await get(GOOD);
    assert.equal(good.status,200);assert.equal(good.headers.get('content-type'),'image/png');assert.equal(good.headers.get('x-content-type-options'),'nosniff');
    assert.ok(Buffer.from(await good.arrayBuffer()).equals(a16.state.picture));
    // The root of the server, not /v1, and without the API key.
    assert.deepEqual(a16.images,[{url:`/images/${GOOD}.png`,authorization:undefined}]);
    const missing=await get(MISSING);assert.equal(missing.status,404);assert.match((await missing.json()).error,/no longer on the server/);
    const before=a16.images.length;
    assert.equal((await get(REDIRECT)).status,502);assert.equal(a16.images.length,before+1,'the redirect was not followed');
    for(const id of [HTML,FAKE])assert.match((await (await get(id)).json()).error,/other than a PNG/);
    for(const id of [HUGE,ENDLESS])assert.match((await (await get(id)).json()).error,/larger than 30 MB/);
    const asked=a16.images.length;
    for(const id of [GOOD.toUpperCase(),GOOD+'0','..%2f..%2fv1%2fmodels',encodeURIComponent('http://foreign.example/x.png')])assert.equal((await get(id)).status,400,id);
    assert.equal(a16.images.length,asked);
    assert.equal((await call(`/chats/none/pictures/${GOOD}`)).status,404);
    assert.equal((await fetch(`${server.url}/api/chats/${chat.id}/pictures/${GOOD}`)).status,403);
    a16.close();assert.equal((await get(GOOD)).status,502);
  }finally{server?.close();a16.close();}
  await assert.rejects(fetchPicture({provider:'openai'},GOOD),{status:404});
});

test('the picture route works in hosted mode, behind the login',async()=>{
  const a16=await pictureServer(),dir=path.resolve('work/pictures-hosted-'+Date.now()),dataDir=path.join(dir,'data');let server;
  try{
    await fs.mkdir(dataDir,{recursive:true});await writeLogin(dataDir,{username:'tester',password:'fixture password'});
    server=await startServer({dataDir,hosted:await createHosted({hosts:['jolt.test'],projectsDir:path.join(dir,'projects'),dataDir}),autoStartUpdates:false});
    const login=await fetch(server.url+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:server.url},body:JSON.stringify({username:'tester',password:'fixture password'})});
    const Cookie=login.headers.get('set-cookie').split(';')[0],plain=client(server),call=(route,body)=>plain(route,body,{Cookie,Origin:server.url});
    await connect(call,a16.url);const chat=await (await call('/chats',{})).json(),route=`/chats/${chat.id}/pictures/${GOOD}`;
    assert.equal((await plain(route)).status,401);assert.equal(a16.images.length,0);
    const good=await call(route);assert.equal(good.status,200);assert.equal(good.headers.get('content-type'),'image/png');assert.equal(good.headers.get('cache-control'),'no-store');
  }finally{server?.close();a16.close();}
});

test('the link stays in the history as sent, without the picture, and attached images still go out',async()=>{
  const a16=await pictureServer(),dataDir=path.resolve('work/pictures-chat-'+Date.now());let server,ws;
  const open=async id=>{const events=[];ws=new WebSocket(server.url.replace('http','ws')+`/stream?chat=${id}&token=${server.token}`);ws.on('message',d=>events.push(JSON.parse(d)));await new Promise(r=>ws.once('open',r));return events;};
  const ask=async(events,message,files=[])=>{
    const from=events.length;ws.send(JSON.stringify({type:'prompt',message,files}));
    for(const until=Date.now()+30000;!events.slice(from).some(e=>e.type==='agent_settled');){
      const error=events.slice(from).find(e=>e.type==='app_error');if(error)throw new Error(error.message);
      if(Date.now()>until)throw new Error('Reply timed out');await new Promise(r=>setTimeout(r,20));
    }
  };
  const assistant=()=>a16.requests.at(-1).messages.filter(m=>m.role==='assistant').map(m=>typeof m.content==='string'?m.content:m.content.map(c=>c.text||'').join(''));
  try{
    server=await startServer({dataDir,autoStartUpdates:false});
    let call=client(server);await connect(call,a16.url);const chat=await (await call('/chats',{})).json();
    let events=await open(chat.id);
    await ask(events,'Draw a lighthouse');await ask(events,'make it night');
    assert.deepEqual(assistant(),[a16.state.answer]);
    assert.doesNotMatch(JSON.stringify(a16.requests.at(-1).messages),/image_url|base64/);
    // Reopening the chat after a restart keeps the text, and it is still sent unchanged.
    ws.close();server.close();server=await startServer({dataDir,autoStartUpdates:false});call=client(server);
    const history=await (await call(`/chats/${chat.id}/history`)).json();
    assert.deepEqual(history.messages.filter(m=>m.role==='assistant').map(m=>m.content.find(c=>c.type==='text').text),[a16.state.answer,a16.state.answer]);
    assert.equal((await call(`/chats/${chat.id}/pictures/${GOOD}`)).status,200);
    events=await open(chat.id);
    const data='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';
    await ask(events,'edit this photo: add snow',[{name:'dot.png',type:'image/png',data}]);
    assert.deepEqual(assistant(),[a16.state.answer,a16.state.answer]);
    const parts=a16.requests.at(-1).messages.findLast(m=>m.role==='user').content;
    assert.match(parts.find(c=>c.type==='image_url').image_url.url,/^data:image\/png;base64,/);
  }finally{ws?.close();server?.close();a16.close();}
});
