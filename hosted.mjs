// Hosted mode: JoltDesk opened in a browser from another device. The desktop app never
// loads this file. It supplies the login check for every request, the project file
// routes, and a separate server for previews.
import express from 'express';
import { promises as fs, createWriteStream } from 'node:fs';
import { createServer } from 'node:http';
import path from 'node:path';
import { randomBytes, randomUUID } from 'node:crypto';
import { pipeline } from 'node:stream/promises';
import { Transform } from 'node:stream';
import { fileURLToPath } from 'node:url';
import extractZip from 'extract-zip';
import yazl from 'yazl';
import { createAuth } from './hosted-auth.mjs';
import { createHostedBrowser, findChromium } from './hosted-browser.mjs';

const root=path.dirname(fileURLToPath(import.meta.url)),publicDir=path.join(root,'public');
// Needed before logging in. Everything else is refused without a session.
const OPEN_FILES=new Map([['/login','login.html'],['/login.js','login.js'],['/login.css','login.css'],['/manifest.webmanifest','manifest.webmanifest'],['/joltdesk-icon.svg','joltdesk-icon.svg'],['/joltdesk-icon.png','joltdesk-icon.png'],...['pwa.js','sw.js','offline.html','icon-192.png','icon-512.png','icon-maskable-512.png'].map(name=>['/'+name,name])]);
const MAX_UPLOAD=1024**3,MAX_UNPACKED=4*1024**3,MAX_ENTRIES=100000;
const loopback=address=>/^(::ffff:)?127\.|^::1$/.test(address||'');
const list=value=>String(value||'').split(',').map(item=>item.trim().toLowerCase()).filter(Boolean);
const hostName=host=>host.replace(/:\d+$/,'');

export function hostedSettings(env){
  const hosts=list(env.JOLT_HOSTS).map(host=>host.replace(/^https?:\/\//,'').replace(/\/.*$/,''));
  if(!hosts.length)throw new Error('Set JOLT_HOSTS to the addresses you open JoltDesk Web with, for example "192.168.1.10,jolt.example.com".');
  const previewUrl=env.JOLT_PREVIEW_URL?new URL(env.JOLT_PREVIEW_URL).origin:'';
  return {listen:env.JOLT_LISTEN||'127.0.0.1',hosts,previewPort:Number(env.JOLT_PREVIEW_PORT)||4318,previewUrl,
    projectsDir:env.JOLT_PROJECTS_DIR,dataDir:env.BOLT_DATA_DIR,chromium:findChromium(env)};
}

export async function createHosted({listen='127.0.0.1',hosts,previewPort=0,previewUrl='',projectsDir,dataDir,authOptions={},chromium=null,browserOptions={}}){
  if(!dataDir||!projectsDir)throw new Error('Set BOLT_DATA_DIR and JOLT_PROJECTS_DIR.');
  const auth=await createAuth({dataDir,...authOptions});
  await fs.mkdir(projectsDir,{recursive:true});
  const projects=await fs.realpath(projectsDir);
  const linkKey=randomBytes(24).toString('base64url'),previews=new Map();
  // Without Chromium there is no Browser tab and no web search.
  const browser=chromium?createHostedBrowser({executable:chromium,profile:path.join(dataDir,'browser-profile'),...browserOptions}):undefined;
  const allowedHost=host=>{
    host=String(host||'').toLowerCase();
    if(!/^(\[[\da-f:]+\]|[\w.-]+)(:\d+)?$/.test(host))return false;
    // An entry without a port allows every port of that name.
    return hosts.includes(host)||hosts.includes(hostName(host))||['127.0.0.1','localhost'].includes(hostName(host));
  };
  const secure=req=>String(req.headers['x-forwarded-proto']||'').split(',')[0].trim()==='https';
  const origin=req=>`${secure(req)?'https':'http'}://${String(req.headers.host).toLowerCase()}`;
  const cookieName=req=>secure(req)?'__Host-joltdesk':'joltdesk';
  const cookies=(req,name)=>String(req.headers.cookie||'').split(';').map(part=>part.trim()).filter(part=>part.startsWith(name+'=')).map(part=>part.slice(name.length+1));
  const cookie=(req,value,seconds)=>`${cookieName(req)}=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${seconds}${secure(req)?'; Secure':''}`;
  const session=req=>auth.find(cookies(req,cookieName(req)));

  function headers(req,res){
    const host=String(req.headers.host).toLowerCase();
    res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cross-Origin-Resource-Policy':'same-origin','X-Frame-Options':'DENY',
      'Content-Security-Policy':`default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://${host} wss://${host}; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'`});
  }
  // Runs before every route of the main server.
  async function guard(req,res,next){
    // The engine's own calls: loopback only, and each route checks a per-chat key.
    if(req.path.startsWith('/internal/'))return loopback(req.socket.remoteAddress)&&!req.headers.origin&&!req.headers['x-forwarded-for']?next():res.status(404).end();
    if(!allowedHost(req.headers.host))return res.status(403).type('text').send('This address is not in JOLT_HOSTS.');
    if(req.headers.origin&&req.headers.origin.toLowerCase()!==origin(req))return res.status(403).end();
    headers(req,res);
    if(OPEN_FILES.has(req.path)&&['GET','HEAD'].includes(req.method))return res.sendFile(OPEN_FILES.get(req.path),{root:publicDir});
    if(req.path==='/auth/login'&&req.method==='POST')return next();
    const found=session(req);
    if(!found){
      if(req.method==='GET'&&req.path==='/')return res.redirect('/login');
      return res.status(401).json({error:'Log in to JoltDesk.'});
    }
    req.joltSession=found;
    // Pages must not stay readable from a cache after logging out.
    res.set('Cache-Control',req.path.startsWith('/vendor/')?'private, max-age=86400':'no-store');
    next();
  }

  // Resolves a path below the projects folder, following links, or throws.
  const inside=target=>target===projects||target.startsWith(projects+path.sep);
  async function projectPath(value,base=projects){
    const text=String(value??'');
    if(text.includes('\0'))throw new Error('This path is not valid.');
    const target=path.resolve(base,text);
    // A new file or folder does not exist yet, so check the closest folder that does.
    let existing=target,rest=[];
    for(;;){
      try{existing=await fs.realpath(existing);break;}
      catch(error){if(error.code!=='ENOENT'||path.dirname(existing)===existing)throw error;rest.unshift(path.basename(existing));existing=path.dirname(existing);}
    }
    const resolved=path.join(existing,...rest);
    if(!inside(resolved))throw new Error('This path is outside the projects folder.');
    return resolved;
  }
  const relative=target=>path.relative(projects,target).split(path.sep).join('/');
  const newName=value=>{
    const name=String(value||'').trim();
    if(!name||name.length>120||/[\\/\0]/.test(name)||/^\.+$/.test(name))throw new Error('Enter a folder name without slashes.');
    return name;
  };
  const limited=max=>{let size=0;return new Transform({transform(chunk,_encoding,done){size+=chunk.length;done(size>max?new Error('This file is too large to upload.'):null,chunk);}});};

  async function addFolder(zip,dir,prefix,modules){
    for(const entry of await fs.readdir(dir,{withFileTypes:true})){
      const full=path.join(dir,entry.name),name=prefix+'/'+entry.name;
      if(entry.isDirectory()){if(entry.name==='node_modules'&&!modules)continue;zip.addEmptyDirectory(name);await addFolder(zip,full,name,modules);}
      else if(entry.isFile())zip.addFile(full,name);
    }
  }

  function mount(app,{chatCwd,findChat}){
    app.post('/auth/login',express.json({limit:'8kb'}),async(req,res)=>{
      if(!req.headers.origin)return res.status(403).end();
      const result=await auth.login(req.socket.remoteAddress,String(req.body?.username||''),String(req.body?.password||''));
      if(result.retryAfter)return res.set('Retry-After',String(result.retryAfter)).status(429).json({error:`Too many wrong attempts. Try again in ${Math.ceil(result.retryAfter/60)} minutes.`});
      if(!result.id)return res.status(401).json({error:'The username or password is not right.'});
      res.set('Set-Cookie',cookie(req,result.id,Math.floor(auth.sessionMs/1000))).json({ok:true});
    });
    app.get('/auth/session',(_req,res)=>res.json({ok:true}));
    app.post('/auth/logout',(req,res)=>{
      if(!req.headers.origin)return res.status(403).end();
      for(const [key,preview] of previews)if(preview.session===req.joltSession.key)previews.delete(key);
      auth.logout(req.joltSession.key);
      res.set('Set-Cookie',cookie(req,'',0)).json({ok:true});
    });
    // The same page as the desktop app, plus what a phone needs.
    app.get(['/','/index.html'],async(_req,res)=>{
      const page=await fs.readFile(path.join(publicDir,'index.html'),'utf8');
      res.type('html').send(page
        .replace('content="width=device-width,initial-scale=1"','content="width=device-width,initial-scale=1,interactive-widget=resizes-content"')
        .replace('</head>','<link rel="manifest" href="/manifest.webmanifest"><link rel="apple-touch-icon" href="/icon-maskable-512.png"><meta name="theme-color" content="#131415"><meta name="apple-mobile-web-app-capable" content="yes"><link rel="stylesheet" href="/hosted.css"><script src="/pwa.js"></script>'+(browser?'<script type="module" src="/hosted-browser.mjs"></script>':'')+'</head>'));
    });

    const requested=async req=>{
      const chat=req.query.chat?findChat(String(req.query.chat)):null;
      if(req.query.chat&&!chat)throw new Error('Chat not found');
      return projectPath(req.query.path,chat?chatCwd(chat):projects);
    };
    app.get('/api/hosted/files',async(req,res)=>{
      const dir=await requested(req),entries=[];
      for(const entry of await fs.readdir(dir,{withFileTypes:true})){
        const stat=await fs.stat(path.join(dir,entry.name)).catch(()=>null);
        if(stat)entries.push({name:entry.name,folder:stat.isDirectory(),size:stat.size,modifiedAt:stat.mtimeMs});
      }
      entries.sort((a,b)=>b.folder-a.folder||a.name.localeCompare(b.name,undefined,{numeric:true}));
      res.json({path:relative(dir),absolute:dir,total:entries.length,entries:entries.slice(0,2000)});
    });
    app.post('/api/hosted/folder',express.json({limit:'8kb'}),async(req,res)=>{
      const dir=await projectPath(path.join(await projectPath(req.body.path),newName(req.body.name)));
      await fs.mkdir(dir);res.json({path:relative(dir),absolute:dir});
    });
    app.put('/api/hosted/upload',async(req,res)=>{
      const target=await requested(req);
      const stat=await fs.stat(target).catch(()=>null);
      if(target===projects||stat?.isDirectory())throw new Error('A folder with this name exists.');
      if(stat&&req.query.replace!=='1')return res.status(409).json({error:`${relative(target)} exists already.`});
      await fs.mkdir(path.dirname(target),{recursive:true});
      const temporary=path.join(path.dirname(target),'.upload-'+randomUUID());
      try{await pipeline(req,limited(MAX_UPLOAD),createWriteStream(temporary,{flags:'wx'}));await fs.rename(temporary,target);}
      finally{await fs.rm(temporary,{force:true});}
      res.json({path:relative(target)});
    });
    // Unpacks a project zip into a new folder named after it.
    app.put('/api/hosted/unzip',async(req,res)=>{
      const parent=await requested(req),name=newName(String(req.query.name||'').replace(/\.zip$/i,''));
      const target=await projectPath(path.join(parent,name));
      if(await fs.stat(target).catch(()=>null))return res.status(409).json({error:`A folder named ${name} exists already.`});
      const work=path.join(parent,'.upload-'+randomUUID());await fs.mkdir(work);
      try{
        const archive=path.join(work,'upload.zip'),unpacked=path.join(work,'files');
        await pipeline(req,limited(MAX_UPLOAD),createWriteStream(archive));
        let size=0,count=0;
        await fs.mkdir(unpacked);
        await extractZip(archive,{dir:unpacked,onEntry(entry){
          if(((entry.externalFileAttributes>>>16)&0xf000)===0xa000)throw new Error('This zip contains links, which are not supported.');
          if((size+=entry.uncompressedSize)>MAX_UNPACKED||++count>MAX_ENTRIES)throw new Error('This zip is too large to unpack.');
        }});
        // Most project zips hold one folder. Use it directly instead of nesting it.
        const top=await fs.readdir(unpacked,{withFileTypes:true});
        await fs.rename(top.length===1&&top[0].isDirectory()?path.join(unpacked,top[0].name):unpacked,target);
      }finally{await fs.rm(work,{recursive:true,force:true});}
      res.json({path:relative(target),absolute:target});
    });

    // Plain links carry the session cookie but no API token. A page on the preview port counts
    // as the same site, so these links also need a key that only the app's own page knows.
    const linkAllowed=(req,res,next)=>req.query.key===linkKey?next():res.status(403).end();
    app.get('/hosted/download',linkAllowed,async(req,res)=>{
      const target=await requested(req),stat=await fs.stat(target);
      if(!stat.isDirectory())return res.download(target,path.basename(target),{dotfiles:'allow'});
      const name=path.basename(target),zip=new yazl.ZipFile();
      zip.on('error',error=>res.destroy(error));
      res.attachment(name+'.zip');
      zip.outputStream.pipe(res);
      try{await addFolder(zip,target,name,req.query.modules==='1');zip.end();}catch(error){res.destroy(error);}
    });
    app.get('/hosted/preview',linkAllowed,async(req,res)=>{
      const file=await requested(req);
      if(!(await fs.stat(file)).isFile())throw new Error('Choose a page to preview.');
      // The page may use files next to it and elsewhere in its project, but no other project.
      const [project]=relative(file).split('/'),base=relative(file).includes('/')?path.join(projects,project):null;
      if(!base)throw new Error('Put the page in a project folder to preview it.');
      const id=randomBytes(24).toString('base64url');
      previews.set(id,{base,session:req.joltSession.key});
      if(previews.size>200)previews.delete(previews.keys().next().value);
      const page=path.relative(base,file).split(path.sep).map(encodeURIComponent).join('/');
      res.redirect(`${previewUrl||`http://${hostName(req.headers.host)}:${previewServer.address().port}`}/p/${id}/${page}`);
    });
  }

  // Previews have their own port, so they are another origin: their scripts cannot read
  // the app's pages or API, and the app's login cookie means nothing here.
  const previewApp=express();
  previewApp.disable('x-powered-by');
  previewApp.use(async(req,res)=>{
    const host=String(req.headers.host||'').toLowerCase();
    if(!allowedHost(host)&&!(previewUrl&&new URL(previewUrl).host===host))return res.status(403).end();
    if(!['GET','HEAD'].includes(req.method))return res.status(405).end();
    const match=/^\/p\/([\w-]{32})(\/.*)$/.exec(req.path);
    // Built sites often load "/assets/…". Those requests use the preview opened last.
    const id=match?.[1]||cookies(req,'joltdesk-preview')[0],preview=previews.get(id);
    if(!preview||!auth.active(preview.session))return res.status(404).type('text').send('This preview has ended. Open it again from JoltDesk.');
    let file;
    try{
      const parts=(match?match[2]:req.path).split('/').filter(Boolean).map(decodeURIComponent);
      if(parts.some(part=>part.startsWith('.')||/[\\/\0]/.test(part)))return res.status(404).end();
      file=await fs.realpath(path.join(preview.base,...parts));
      if((await fs.stat(file)).isDirectory()){
        if(!req.path.endsWith('/'))return res.redirect(req.path.replace(/^\/+/,'/')+'/');
        file=await fs.realpath(path.join(file,'index.html'));
      }
    }catch{return res.status(404).type('text').send('File not found.');}
    const real=await fs.realpath(preview.base);
    if(!file.startsWith(real+path.sep)||path.relative(real,file).split(path.sep).some(part=>part.startsWith('.')))return res.status(404).end();
    res.set({'X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','Cache-Control':'no-store'});
    if(match)res.set('Set-Cookie',`joltdesk-preview=${id}; Path=/; HttpOnly; SameSite=Lax`);
    res.sendFile(file,{dotfiles:'allow'});
  });
  previewApp.use((_error,_req,res,_next)=>res.status(404).end());
  const previewServer=createServer(previewApp);
  await new Promise((resolve,reject)=>{previewServer.once('error',reject);previewServer.listen(previewPort,listen,resolve);});

  // Proxies close quiet connections, often after a minute, and phones drop them without notice.
  const sockets=new Set();
  const beat=setInterval(()=>{
    for(const socket of sockets){
      if(!auth.active(socket.joltSession)){socket.close(4401,'Logged out');continue;}
      if(socket.joltAlive===false){socket.terminate();continue;}
      socket.joltAlive=false;socket.ping();
    }
  },25000);beat.unref();

  return {
    listen,projectsDir:projects,workspaceDir:path.join(projects,'workspace'),vault:auth.vault,browser,webTools:browser?.webTools,auth,guard,mount,projectPath,
    previewPort:previewServer.address().port,
    publicConfig:()=>({projectsDir:projects,linkKey}),
    allowUpgrade(req){
      if(!allowedHost(req.headers.host)||String(req.headers.origin||'').toLowerCase()!==origin(req))return null;
      return session(req);
    },
    track(socket,found){
      found.session.sockets.add(socket);sockets.add(socket);socket.joltSession=found.key;socket.joltAlive=true;
      socket.on('pong',()=>{socket.joltAlive=true;});
      socket.on('close',()=>{found.session.sockets.delete(socket);sockets.delete(socket);});
    },
    close(){clearInterval(beat);browser?.close();previewServer.close();previewServer.closeAllConnections();}
  };
}
