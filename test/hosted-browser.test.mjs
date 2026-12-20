import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {createServer} from 'node:http';
import path from 'node:path';
import {WebSocket} from 'ws';
import {createHosted} from '../hosted.mjs';
import {writeLogin} from '../hosted-auth.mjs';
import {createHostedBrowser,findChromium} from '../hosted-browser.mjs';
import {startServer} from '../server.mjs';

const chromium=findChromium(),skip=chromium?false:'No Chromium or Edge on this computer';
const fresh=async name=>{const dir=path.resolve('work',name+'-'+Date.now()+'-'+Math.random().toString(36).slice(2));await fs.mkdir(dir,{recursive:true});return dir;};
const signal=()=>AbortSignal.timeout(40000);
const files={allowFiles:true,allowWeb:false};
// The test browser needs a sandbox setting only where the system offers none, such as some CI machines.
const args=process.env.JOLT_TEST_BROWSER_ARGS?.split(' ')||[];
const until=async(check,what)=>{for(let i=0;i<150;i++){const value=await check();if(value)return value;await new Promise(r=>setTimeout(r,100));}throw new Error('Timed out: '+what);};

test('the agent opens, reads, uses and photographs a page it built',{skip},async()=>{
  const dir=await fresh('hosted-browser'),page=path.join(dir,'game.html');
  await fs.writeFile(page,`<!doctype html><title>Game</title><h1>Ready</h1><input id="name" placeholder="Name"><input type="password"><button onclick="document.querySelector('h1').textContent='Hi '+document.querySelector('#name').value">Go</button>
    <script>addEventListener('keydown',e=>{if(e.key==='ArrowUp')document.title='Jumped '+e.isTrusted});console.warn('low battery');missingFunction()</script>`);
  const browser=createHostedBrowser({executable:chromium,profile:path.join(dir,'profile'),args});
  try{
    const run=(kind,input,options=files)=>browser.agent(kind,input,signal(),options);
    const opened=await run('browser-open',{url:page});
    assert.match(opened.text,/Ready/);assert.match(opened.elements,/\[0\] textbox "Name"/);
    assert.ok(opened.console.some(e=>e.level==='error'&&/missingFunction is not defined/.test(e.text)));assert.ok(opened.console.some(e=>e.level==='warning'&&/low battery/.test(e.text)));
    await run('browser-type',{element:0,text:'Ada'});
    assert.match((await run('browser-click',{element:2})).text,/Hi Ada/);
    assert.equal((await run('browser-press',{key:'ArrowUp'})).title,'Jumped true');
    // Holding keys, alone, together and in a row, with every key released at the end.
    const held=path.join(dir,'hold.html');await fs.writeFile(held,`<title>Hold</title><p id="now"></p><input type="password" id="p"><script>const down={},log=[];let t={};for(const type of ['keydown','keyup'])addEventListener(type,e=>{if(e.repeat)return;if(type==='keydown'){down[e.code]=1;t[e.code]=performance.now();}else{delete down[e.code];log.push(e.code+':'+Math.round((performance.now()-t[e.code])/100)/10);}now.textContent='down '+Object.keys(down)+' log '+log;});</script>`);
    await run('browser-open',{url:held});
    assert.match((await run('browser-press',{key:'ArrowUp+d',seconds:1})).text,/down ArrowUp,KeyD/);
    let text=(await run('browser-read',{})).text;assert.match(text,/down log/);assert.match(text,/ArrowUp:1(\.[0-3])?\b/);
    assert.match((await run('browser-press',{steps:[{key:'w',seconds:0.5},{key:'w+a',seconds:0.5}]})).text,/down KeyW,KeyA/);
    text=(await run('browser-read',{})).text;assert.match(text,/KeyW:1(\.[0-4])?\b/);assert.match(text,/down log/);
    await assert.rejects(run('browser-press',{key:'ArrowUp',seconds:31}),/at most 30/);await assert.rejects(run('browser-press',{key:'F13'}),/Use one of these keys/);
    await assert.rejects(browser.agent('browser-press',{key:'ArrowUp',seconds:20},AbortSignal.timeout(400),files));assert.match((await run('browser-read',{})).text,/down log/);
    await run('browser-open',{url:page});
    await assert.rejects(run('browser-type',{element:1,text:'x'}),/password/);
    const shot=await run('browser-screenshot',{});assert.equal(Buffer.from(shot.image,'base64').subarray(0,2).toString('hex'),'ffd8');
    // The same limits as the desktop app.
    await assert.rejects(run('browser-open',{url:page},{allowFiles:false,allowWeb:true}),/Read files/);
    await assert.rejects(run('browser-open',{url:'http://127.0.0.1:9/'}),/Turn on Web/);
    await assert.rejects(run('browser-open',{url:'http://192.168.1.1/'},{allowFiles:true,allowWeb:true}),/outside the public web/);
    await assert.rejects(browser.run('navigate','file:///etc/passwd'),/HTTP and HTTPS/);
  }finally{browser.close();}
});

test('fetched pages are parsed without running them',{skip},async()=>{
  const dir=await fresh('hosted-parse');let hits=0;
  const trap=createServer((_req,res)=>{hits++;res.end();});await new Promise(r=>trap.listen(0,'127.0.0.1',r));
  const at=`http://127.0.0.1:${trap.address().port}`,browser=createHostedBrowser({executable:chromium,profile:path.join(dir,'profile'),args});
  try{
    const html=`<title>T</title><main><p>Plain words</p><img src="${at}/i" onerror="fetch('${at}/x')"><script>fetch('${at}/s')</script></main>`;
    assert.match(JSON.stringify(await browser.parse({html,url:'https://example.com/'},false)),/Plain words/);
    const results='<div class="result"><a class="result__a" href="https://example.com/a">First</a><a class="result__snippet">About it</a></div>';
    const found=await browser.parse({html:results,url:'https://html.duckduckgo.com/html/'},true);
    assert.match(JSON.stringify(found),/example\.com\/a/);
    await new Promise(r=>setTimeout(r,300));assert.equal(hits,0);
  }finally{browser.close();trap.close();}
});

test('the Browser tab needs a login and streams pictures',{skip},async()=>{
  const dir=await fresh('hosted-stream'),dataDir=path.join(dir,'data');await writeLogin(dataDir,{username:'tester',password:'correct horse battery'});
  const site=createServer((_req,res)=>res.setHeader('Content-Type','text/html').end('<title>Site</title><body style="margin:0"><button style="width:300px;height:200px" onclick="document.title=\'Pressed\'">Press</button><textarea style="position:fixed;left:310px;top:100px;width:200px;height:200px" oninput="document.title=this.value"></textarea>'));
  await new Promise(r=>site.listen(0,'127.0.0.1',r));
  const hosted=await createHosted({hosts:['jolt.test'],projectsDir:path.join(dir,'projects'),dataDir,chromium,browserOptions:{args}});
  const server=await startServer({dataDir,hosted,autoStartUpdates:false}),url=`${server.url.replace('http','ws')}/browser?token=${server.token}`;
  const open=headers=>new Promise(resolve=>{const ws=new WebSocket(url,{headers});ws.once('open',()=>resolve(ws));ws.once('error',()=>resolve(null));});
  try{
    assert.equal(await open({Origin:server.url}),null);
    const login=await fetch(server.url+'/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:server.url},body:JSON.stringify({username:'tester',password:'correct horse battery'})});
    const cookie=login.headers.get('set-cookie').split(';')[0];
    assert.equal(await open({Origin:'http://evil.example',Cookie:cookie}),null);
    assert.match(await (await fetch(server.url+'/',{headers:{Cookie:cookie}})).text(),/hosted-browser\.mjs/);
    assert.equal(hosted.browser.running,false,'Chromium starts only when it is needed');
    const ws=await open({Origin:server.url,Cookie:cookie}),replies=new Map();let state={tabs:[]},frames=0,seq=0;
    ws.on('message',(data,binary)=>{if(binary){frames++;ws.send('{"type":"ack"}');return;}const m=JSON.parse(data);if(m.type==='state')state=m;if(m.type==='reply')replies.set(m.id,m);});
    const command=async(name,arg)=>{const id=++seq;ws.send(JSON.stringify({type:'command',id,name,arg}));const reply=await until(()=>replies.get(id),name);if(reply.error)throw new Error(reply.error);return reply.result;};
    const input=message=>ws.send(JSON.stringify({type:'input',...message}));
    const title=()=>state.tabs.find(t=>t.id===state.active)?.title;
    await command('new-tab',`http://127.0.0.1:${site.address().port}/`);await command('show',{width:600,height:400,scale:1});
    await until(()=>title()==='Site','the page');await until(()=>frames>0,'a picture');
    for(const event of ['mousePressed','mouseReleased'])input({kind:'mouse',event,x:50,y:50,button:'left',buttons:1,clicks:1});
    await until(()=>title()==='Pressed','the click');
    for(const event of ['mousePressed','mouseReleased'])input({kind:'mouse',event,x:330,y:190,button:'left',buttons:1,clicks:1});
    input({kind:'key',event:'keyDown',key:'a',code:'KeyA',keyCode:65,text:'a'});input({kind:'text',text:'é 好'});
    await until(()=>title()==='aé 好','typing');
    assert.match((await command('read')).title,/é/);
    await command('close-tab',state.active);await until(()=>!state.tabs.length,'no tabs');
    ws.close();
  }finally{server.close();site.close();}
});
