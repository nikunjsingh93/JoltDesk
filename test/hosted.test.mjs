import {test} from 'node:test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import {request,createServer} from 'node:http';
import path from 'node:path';
import {spawnSync} from 'node:child_process';
import {WebSocket} from 'ws';
import {createAuth,writeLogin,checkPassword,readLogin} from '../hosted-auth.mjs';
import {createHosted,hostedSettings} from '../hosted.mjs';
import {startServer} from '../server.mjs';

const USER='tester',PASSWORD='correct horse battery';
const fresh=async name=>{const dir=path.resolve('work',name+'-'+Date.now()+'-'+Math.random().toString(36).slice(2));await fs.mkdir(dir,{recursive:true});return dir;};
// fetch() does not allow setting Host, so use a plain request.
function call(base,route,{method='GET',headers={},body}={}){
  const url=new URL(base);
  return new Promise((resolve,reject)=>{
    const req=request({host:url.hostname,port:url.port,path:route,method,headers},res=>{const chunks=[];res.on('data',c=>chunks.push(c));res.on('end',()=>{const data=Buffer.concat(chunks);resolve({status:res.statusCode,headers:res.headers,data,text:data.toString(),json:()=>JSON.parse(data)});});});
    req.on('error',reject);req.end(body);
  });
}
async function start({dir,authOptions,previewUrl}={}){
  dir||=await fresh('hosted');const dataDir=path.join(dir,'data');
  if(!await readLogin(dataDir))await writeLogin(dataDir,{username:USER,password:PASSWORD});
  const hosted=await createHosted({hosts:['jolt.test'],projectsDir:path.join(dir,'projects'),dataDir,authOptions,previewUrl});
  const server=await startServer({dataDir,hosted,autoStartUpdates:false});
  const origin=server.url;
  const login=async(password=PASSWORD,username=USER,headers={})=>call(origin,'/auth/login',{method:'POST',headers:{'Content-Type':'application/json',Origin:origin,...headers},body:JSON.stringify({username,password})});
  const signIn=async()=>{const r=await login();assert.equal(r.status,200);const cookie=r.headers['set-cookie'][0].split(';')[0];
    const api=(route,{method='GET',body,headers={}}={})=>call(origin,'/api'+route,{method,headers:{Cookie:cookie,'X-Bolt-Token':server.token,Origin:origin,'Content-Type':'application/json',...headers},body:body===undefined||Buffer.isBuffer(body)?body:JSON.stringify(body)});
    return {cookie,api,setCookie:r.headers['set-cookie'][0]};};
  return {dir,dataDir,hosted,server,origin,login,signIn,preview:`http://127.0.0.1:${hosted.previewPort}`};
}
const socketResult=(url,options)=>new Promise(resolve=>{const ws=new WebSocket(url,options);ws.once('open',()=>resolve(ws));ws.once('error',()=>resolve(null));});

test('hosted mode needs a login and allowed hosts before it starts',async()=>{
  const dir=await fresh('hosted-none');
  await assert.rejects(createHosted({hosts:['a'],projectsDir:path.join(dir,'p'),dataDir:dir}),/No login is set up/);
  assert.throws(()=>hostedSettings({}),/JOLT_HOSTS/);
  const run=spawnSync(process.execPath,['server.mjs'],{env:{...process.env,JOLT_HOSTED:'1',JOLT_LISTEN:'0.0.0.0',JOLT_HOSTS:'a',BOLT_DATA_DIR:dir,JOLT_PROJECTS_DIR:path.join(dir,'p')},encoding:'utf8',timeout:20000});
  assert.equal(run.status,1);assert.match(run.stderr,/did not start: No login is set up/);
});

test('nothing but the login page answers without a session',async()=>{
  const t=await start();
  try{
    for(const route of ['/api/config','/bootstrap.js','/app.js','/hosted.mjs','/index.html','/vendor/marked/package.json','/auth/session','/hosted/download?path=x'])assert.equal((await call(t.origin,route)).status,401,route);
    // The API token alone is not enough.
    assert.equal((await call(t.origin,'/api/config',{headers:{'X-Bolt-Token':t.server.token}})).status,401);
    const home=await call(t.origin,'/');assert.equal(home.status,302);assert.equal(home.headers.location,'/login');
    // What installing as an app needs before logging in.
    const manifest=(await call(t.origin,'/manifest.webmanifest')).json();for(const route of ['/sw.js','/pwa.js','/offline.html',...manifest.icons.map(icon=>icon.src)])assert.equal((await call(t.origin,route)).status,200,route);
    const page=await call(t.origin,'/login');assert.equal(page.status,200);assert.ok(!page.text.includes(t.server.token));
    assert.equal((await call(t.origin,'/internal/chats/x/web',{method:'POST',headers:{'Content-Type':'application/json'},body:'{}'})).status,403);
    assert.equal((await call(t.origin,'/internal/chats/x/web',{method:'POST',headers:{'X-Forwarded-For':'1.2.3.4'}})).status,404);
    const ws=t.origin.replace('http','ws');
    assert.equal(await socketResult(`${ws}/stream?chat=x&token=${t.server.token}`,{origin:t.origin}),null);
  }finally{t.server.close();}
});

test('login, cookie, logout, hosts and origins',async()=>{
  const t=await start();
  try{
    assert.equal((await t.login('wrong password')).status,401);assert.equal((await t.login(PASSWORD,'someone')).status,401);
    assert.equal((await t.login(PASSWORD,USER,{Origin:'http://evil.example'})).status,403);
    const {cookie,api,setCookie}=await t.signIn();
    assert.match(setCookie,/HttpOnly; SameSite=Strict/);assert.ok(!setCookie.includes('Secure'));
    const config=(await api('/config')).json();assert.ok(config.hosted.projectsDir);assert.equal(config.native,false);
    assert.match((await call(t.origin,'/bootstrap.js',{headers:{Cookie:cookie}})).text,/BOLT_TOKEN/);
    const home=await call(t.origin,'/',{headers:{Cookie:cookie}});assert.match(home.text,/manifest\.webmanifest/);assert.match(home.headers['content-security-policy'],/frame-ancestors 'none'/);
    // The session does not replace the API token, which protects against other sites.
    assert.equal((await call(t.origin,'/api/config',{headers:{Cookie:cookie}})).status,403);
    assert.equal((await api('/config',{headers:{Origin:'null'}})).status,403);
    assert.equal((await api('/config',{headers:{Host:'evil.example'}})).status,403);
    assert.equal((await api('/config',{headers:{Host:'jolt.test',Origin:'http://jolt.test'}})).status,200);
    // Behind an HTTPS proxy the cookie is Secure and the origin is https.
    const proxied=await t.login(PASSWORD,USER,{Host:'jolt.test','X-Forwarded-Proto':'https',Origin:'https://jolt.test'});
    assert.match(proxied.headers['set-cookie'][0],/^__Host-joltdesk=.*Path=\/;.*; Secure$/);
    const chat=(await api('/chats',{method:'POST',body:{}})).json(),ws=`${t.origin.replace('http','ws')}/stream?chat=${chat.id}`;
    const open=(token,headers,origin=t.origin)=>socketResult(`${ws}&token=${token}`,{headers,origin});
    assert.equal(await open('nope',{Cookie:cookie}),null);assert.equal(await open(t.server.token,{Cookie:'joltdesk=x'}),null);
    assert.equal(await open(t.server.token,{Cookie:cookie},'http://evil.example'),null);
    const socket=await open(t.server.token,{Cookie:'joltdesk=planted; '+cookie});assert.ok(socket);
    const closed=new Promise(r=>socket.once('close',r));
    assert.equal((await call(t.origin,'/auth/logout',{method:'POST',headers:{Cookie:cookie}})).status,403);
    assert.equal((await call(t.origin,'/auth/logout',{method:'POST',headers:{Cookie:cookie,Origin:t.origin}})).status,200);
    assert.equal(await closed,4401);assert.equal((await api('/config')).status,401);
  }finally{t.server.close();}
});

test('wrong attempts are limited, also in parallel, and sessions expire',async()=>{
  const dir=await fresh('hosted-auth');let time=1000;
  await writeLogin(dir,{username:USER,password:PASSWORD});
  const auth=await createAuth({dataDir:dir,now:()=>time,sessionMs:1000});
  const results=await Promise.all(Array.from({length:8},()=>auth.login('a',USER,'wrong password')));
  assert.equal(results.filter(r=>r.retryAfter).length,3);
  assert.ok((await auth.login('a',USER,PASSWORD)).retryAfter);
  const {id}=await auth.login('b',USER,PASSWORD);assert.ok(auth.find([id]));
  time+=1001;assert.equal(auth.find([id]),null);
  time+=16*60*1000;assert.ok((await auth.login('a',USER,PASSWORD)).id);
});

test('API keys are encrypted, stay locked until login, and survive a password change',async()=>{
  const provider=createServer((req,res)=>{if(req.headers.authorization!=='Bearer fixture-key-123'){res.writeHead(401);return res.end();}res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'fixture-model',context_length:32000}]}));});
  await new Promise(r=>provider.listen(0,'127.0.0.1',r));
  let t=await start();const {dir,dataDir}=t;
  const everything=async folder=>(await Promise.all((await fs.readdir(folder,{withFileTypes:true,recursive:true})).filter(e=>e.isFile()).map(e=>fs.readFile(path.join(e.parentPath,e.name),'latin1')))).join('\n');
  try{
    let {api}=await t.signIn();
    const connected=await api('/connect',{method:'POST',body:{provider:'local',baseUrl:`http://127.0.0.1:${provider.address().port}/v1`,key:'fixture-key-123',remember:true}});
    assert.equal(connected.status,200,connected.text);assert.ok(!connected.text.includes('fixture-key-123'));assert.equal(connected.json().connections[0].hasSavedKey,true);
    assert.ok(!(await everything(dataDir)).includes('fixture-key-123'));
    t.server.close();
    await assert.rejects(writeLogin(dataDir,{username:USER,password:'another password',currentPassword:'wrong'}),/not right/);
    await writeLogin(dataDir,{username:USER,password:'another password',currentPassword:PASSWORD});
    t=await start({dir});assert.equal(t.hosted.auth.locked,true);assert.equal(await t.hosted.vault.get(),'');
    assert.equal((await t.login()).status,401);
    const ok=await t.login('another password');assert.equal(ok.status,200);
    api=route=>call(t.origin,'/api'+route,{headers:{Cookie:ok.headers['set-cookie'][0].split(';')[0],'X-Bolt-Token':t.server.token}});
    const config=(await api('/config')).json();assert.equal(config.connections[0].hasSavedKey,true);assert.equal(config.connected,true);
    const statuses=(await api('/connections/status')).json().statuses;assert.equal(Object.values(statuses)[0].state,'connected');
    // Without the old password the saved keys are removed.
    await writeLogin(dataDir,{username:USER,password:PASSWORD});await assert.rejects(fs.stat(path.join(dataDir,'api-keys.json')));
    assert.equal(await checkPassword(await readLogin(dataDir),USER,'another password'),null);
    await assert.rejects(writeLogin(dataDir,{username:USER,password:'short'}),/at least|10 to/);
  }finally{t.server.close();provider.close();}
});

test('project files: folders, upload, download, zip and limits to the projects folder',async()=>{
  const t=await start();
  try{
    const {api,cookie}=await t.signIn(),{linkKey,projectsDir}=(await api('/config')).json().hosted;
    const get=(kind,query)=>call(t.origin,`/hosted/${kind}?${new URLSearchParams({key:linkKey,...query})}`,{headers:{Cookie:cookie}});
    const made=(await api('/hosted/folder',{method:'POST',body:{path:'',name:'game'}})).json();assert.equal(made.path,'game');
    for(const name of ['../out','..','a/b',''])assert.equal((await api('/hosted/folder',{method:'POST',body:{path:'',name}})).status,400,name);
    const put=(query,body,route='upload')=>api(`/hosted/${route}?${new URLSearchParams(query)}`,{method:'PUT',body:Buffer.from(body),headers:{'Content-Type':'application/octet-stream'}});
    assert.equal((await put({path:'game/src/main.js'},'one')).status,200);
    assert.equal((await put({path:'game/src/main.js'},'two')).status,409);assert.equal((await put({path:'game/src/main.js',replace:'1'},'two')).status,200);
    assert.equal(await fs.readFile(path.join(projectsDir,'game','src','main.js'),'utf8'),'two');
    for(const route of ['../escape.txt','/etc/escape','game/../../data/login.json'])assert.equal((await put({path:route},'x')).status,400,route);
    for(const route of ['..','../data'])assert.equal((await api('/hosted/files?'+new URLSearchParams({path:route}))).status,400,route);
    // A link inside the project must not lead out of it.
    await fs.symlink(t.dataDir,path.join(projectsDir,'game','leak'),'junction');
    assert.equal((await api('/hosted/files?path=game/leak')).status,400);assert.equal((await get('download',{path:'game/leak/login.json'})).status,400);
    assert.equal((await get('download',{path:'game/src/main.js',key:'x'})).status,403);
    const file=await get('download',{path:'game/src/main.js'});assert.equal(file.text,'two');assert.match(file.headers['content-disposition'],/attachment/);
    await fs.mkdir(path.join(projectsDir,'game','node_modules'));await fs.writeFile(path.join(projectsDir,'game','node_modules','big.js'),'x');
    const zip=await get('download',{path:'game'});assert.equal(zip.status,200);assert.ok(zip.data.includes('game/src/main.js'));assert.ok(!zip.data.includes('big.js'));assert.ok(!zip.data.includes('login.json'));
    assert.ok((await get('download',{path:'game',modules:'1'})).data.includes('big.js'));
    const unzipped=await put({path:'',name:'copy.zip'},zip.data,'unzip');assert.equal(unzipped.status,200,unzipped.text);
    assert.equal(await fs.readFile(path.join(projectsDir,'copy','src','main.js'),'utf8'),'two');
    assert.equal((await put({path:'',name:'copy.zip'},zip.data,'unzip')).status,409);assert.equal((await put({path:'',name:'bad.zip'},'not a zip','unzip')).status,400);
    assert.deepEqual((await fs.readdir(projectsDir)).sort(),['copy','game']);
    assert.equal((await api('/projects',{method:'POST',body:{name:'Out',path:t.dataDir}})).status,400);
    const project=(await api('/projects',{method:'POST',body:{name:'Game',path:made.absolute}})).json();assert.equal(project.path,made.absolute);
    assert.equal((await api('/binary',{method:'POST',body:{path:'/bin/sh'}})).status,400);
  }finally{t.server.close();}
});

test('previews run on another origin, see only their project, and end with the session',async()=>{
  const t=await start();
  try{
    const {api,cookie}=await t.signIn(),{linkKey,projectsDir}=(await api('/config')).json().hosted;
    await fs.mkdir(path.join(projectsDir,'game','assets'),{recursive:true});await fs.mkdir(path.join(projectsDir,'other'));
    await fs.writeFile(path.join(projectsDir,'game','index.html'),'<script src="/assets/a.js"></script>');await fs.writeFile(path.join(projectsDir,'game','assets','a.js'),'1');
    await fs.writeFile(path.join(projectsDir,'game','.env'),'SECRET=1');await fs.writeFile(path.join(projectsDir,'other','index.html'),'other');
    const open=(query,headers={Cookie:cookie})=>call(t.origin,'/hosted/preview?'+new URLSearchParams(query),{headers});
    assert.equal((await open({path:'game/index.html'})).status,403);assert.equal((await open({path:'game/index.html',key:linkKey},{})).status,401);
    const opened=await open({path:'game/index.html',key:linkKey});assert.equal(opened.status,302);
    const url=new URL(opened.headers.location);assert.equal(url.port,String(t.hosted.previewPort));assert.notEqual(url.origin,t.origin);
    const page=await call(t.preview,url.pathname);assert.equal(page.status,200);assert.match(page.headers['content-type'],/html/);
    const id=url.pathname.split('/')[2],previewCookie=page.headers['set-cookie'][0].split(';')[0];
    assert.equal((await call(t.preview,'/assets/a.js',{headers:{Cookie:previewCookie}})).text,'1');assert.equal((await call(t.preview,'/assets/a.js')).status,404);
    for(const bad of ['.env','..%2fother%2findex.html','%2e%2e/other/index.html','..%5cother%5cindex.html','missing.js'])assert.equal((await call(t.preview,`/p/${id}/${bad}`)).status,404,bad);
    assert.equal((await call(t.preview,'/api/config',{headers:{Cookie:cookie}})).status,404);
    assert.equal((await call(t.preview,url.pathname,{headers:{Host:'evil.example'}})).status,403);
    // A script on the preview page sends the login cookie, because ports share cookies, but is refused.
    assert.equal((await api('/config',{headers:{Origin:t.preview}})).status,403);
    await call(t.origin,'/auth/logout',{method:'POST',headers:{Cookie:cookie,Origin:t.origin}});
    assert.equal((await call(t.preview,url.pathname)).status,404);
  }finally{t.server.close();}
});

test('the desktop server ignores hosted mode',async()=>{
  const server=await startServer({dataDir:await fresh('hosted-off'),autoStartUpdates:false});
  try{
    assert.equal((await call(server.url,'/login')).status,404);assert.equal((await call(server.url,'/',{headers:{Host:'jolt.test'}})).status,403);
    const config=(await call(server.url,'/api/config',{headers:{'X-Bolt-Token':server.token}})).json();assert.equal('hosted' in config,false);
    assert.ok(!(await call(server.url,'/')).text.includes('hosted.css'));
  }finally{server.close();}
});
