// The Browser tab in hosted mode. Chromium runs on the server, its picture is streamed to the
// devices that watch it, and their mouse, touch and keyboard input is sent back. The agent uses
// the same browser-agent.cjs as the desktop app, through a small stand-in for Electron's webContents.
// Chromium is controlled over a private pipe, so there is no debugging port to connect to.
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { existsSync, promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const require=createRequire(import.meta.url);
const {createBrowserAgent}=require('./browser-agent.cjs');
const {HOME,record,normalizeAddress,readDocument}=require('./browser-common.cjs');
const {webToolsWith,parsePage,assertPublicAddress}=require('./web-tools.cjs');

const WORLD='joltdesk',DEFAULT_SIZE={width:1280,height:800,scale:1},MAX_TABS=12;
const isWeb=url=>/^https?:\/\//i.test(url);
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const clamp=(value,min,max,fallback)=>Number.isFinite(Number(value))?Math.max(min,Math.min(max,Number(value))):fallback;
// Electron key names used by browser-agent.cjs, as DevTools key events.
const KEYS={Enter:['Enter',13],Tab:['Tab',9],Escape:['Escape',27],Backspace:['Backspace',8],Delete:['Delete',46],Space:[' ',32,'Space'],
  Up:['ArrowUp',38],Down:['ArrowDown',40],Left:['ArrowLeft',37],Right:['ArrowRight',39],PageUp:['PageUp',33],PageDown:['PageDown',34],Home:['Home',36],End:['End',35]};

// One Chromium process and its DevTools connection.
class Chromium extends EventEmitter{
  constructor({executable,profile,args=[]}){
    super();this.seq=0;this.pending=new Map();this.closed=false;this.errors='';
    this.child=spawn(executable,['--remote-debugging-pipe','--headless=new',`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-background-networking','--disable-component-update','--disable-sync','--disable-breakpad','--mute-audio','--password-store=basic','--hide-crash-restore-bubble',
      '--use-angle=swiftshader','--enable-unsafe-swiftshader',...(/msedge/i.test(executable)?['--edge-skip-compat-layer-relaunch']:[]),...args,'about:blank'],{stdio:['ignore','ignore','pipe','pipe','pipe'],windowsHide:true});
    let parts=[];
    this.child.stdio[4].on('data',chunk=>{
      let start=0,end;
      while((end=chunk.indexOf(0,start))>=0){
        parts.push(chunk.subarray(start,end));start=end+1;
        const text=Buffer.concat(parts).toString('utf8');parts=[];
        this.receive(JSON.parse(text));
      }
      if(start<chunk.length)parts.push(chunk.subarray(start));
    });
    this.child.stdio[3].on('error',()=>{});this.child.stdio[4].on('error',()=>{});
    this.child.stderr.on('data',data=>{this.errors=(this.errors+data).slice(-2000);});
    this.child.on('error',error=>this.end(new Error('The server browser could not start: '+error.message)));
    this.child.on('exit',()=>this.end(new Error('The server browser closed.')));
  }
  receive(message){
    if(message.id){
      const wait=this.pending.get(message.id);if(!wait)return;
      this.pending.delete(message.id);
      message.error?wait.reject(new Error(message.error.message)):wait.resolve(message.result);
    }else this.emit('event',message.method,message.params,message.sessionId);
  }
  send(method,params={},sessionId){
    if(this.closed)return Promise.reject(new Error('The server browser closed.'));
    const id=++this.seq;
    const result=new Promise((resolve,reject)=>this.pending.set(id,{resolve,reject}));
    this.child.stdio[3].write(JSON.stringify({id,method,params,...(sessionId?{sessionId}:{})})+'\0');
    return result;
  }
  end(error){
    if(this.closed)return;this.closed=true;
    for(const wait of this.pending.values())wait.reject(error);this.pending.clear();this.emit('closed');
  }
  close(){if(!this.closed){this.send('Browser.close').catch(()=>{});const timer=setTimeout(()=>this.child.kill('SIGKILL'),3000);timer.unref();this.child.once('exit',()=>clearTimeout(timer));}}
}

export function findChromium(env=process.env){
  return [env.CHROME_BIN,'/usr/bin/chromium','/usr/bin/google-chrome',env['ProgramFiles(x86)']&&path.join(env['ProgramFiles(x86)'],'Microsoft/Edge/Application/msedge.exe')].find(file=>file&&existsSync(file))||null;
}

export function createHostedBrowser({executable,profile,args,idleMs=15*60*1000,checkPublic=assertPublicAddress}){
  const viewers=new Set(),tabs=[];
  let chromium=null,starting=null,active=null,seq=0,size={...DEFAULT_SIZE},lastUse=Date.now(),remembered=[],casting=null,closed=false;

  const emit=message=>{const text=JSON.stringify(message);for(const viewer of viewers)if(viewer.ws.readyState===1)viewer.ws.send(text);};
  const current=()=>tabs.find(tab=>tab.id===active);
  const tabState=tab=>({id:tab.id,title:tab.title||tab.url||'New tab',url:tab.url,loading:tab.loading,agent:tab.agent,error:tab.error});
  const state=()=>{const tab=current();return {type:'state',tabs:tabs.map(tabState),active,canGoBack:!!tab?.back,canGoForward:!!tab?.forward};};
  let scheduled=false;
  const push=()=>{if(scheduled)return;scheduled=true;setImmediate(()=>{scheduled=false;emit(state());});};
  const touch=()=>{lastUse=Date.now();};

  async function ensure(){
    touch();
    if(closed)throw new Error('JoltDesk is closing.');
    if(chromium&&!chromium.closed)return;
    starting||=(async()=>{
      if(!executable)throw new Error('Chromium is not installed on this server.');
      await fs.mkdir(profile,{recursive:true});
      // A lock left by an earlier container names another host and would block the start.
      for(const name of ['SingletonLock','SingletonCookie','SingletonSocket'])await fs.rm(path.join(profile,name),{force:true});
      const next=new Chromium({executable,profile,args});
      next.on('event',(method,params,session)=>{if(next===chromium||!chromium)onEvent(method,params,session);});
      next.on('closed',()=>{if(chromium===next)stopped();});
      chromium=next;
      try{
        const {product,userAgent}=await next.send('Browser.getVersion');
        next.userAgent=userAgent.replace('HeadlessChrome','Chrome');next.product=product;
        await next.send('Browser.setDownloadBehavior',{behavior:'deny',eventsEnabled:true});
        await next.send('Target.setDiscoverTargets',{discover:true});
        const {targetInfos}=await next.send('Target.getTargets');
        next.blank=targetInfos.find(target=>target.type==='page')?.targetId;
      }catch(error){next.close();if(chromium===next)chromium=null;throw new Error(`${error.message} ${next.errors.split('\n').filter(line=>/ERROR|FATAL/.test(line)).slice(-1)}`.trim());}
      const urls=remembered;remembered=[];for(const url of urls)createTab(url);
    })().finally(()=>{starting=null;});
    return starting;
  }
  function stopped(){
    chromium=null;casting=null;
    remembered=tabs.map(tab=>tab.url).filter(isWeb);
    for(const tab of tabs.splice(0)){tab.loading=false;tab.events.emit('stopped');}
    active=null;push();
  }
  // Frees the memory when nobody watches and the agent has not used the browser for a while.
  const idle=setInterval(()=>{if(chromium&&![...viewers].some(v=>v.watching)&&Date.now()-lastUse>idleMs)chromium.close();},30000);idle.unref();

  // Opens a tab at once and connects it in the background; commands wait for tab.ready.
  function createTab(url,{agent=false,targetId=null,activate=true}={}){
    if(tabs.length>=MAX_TABS)close(tabs.find(tab=>tab.id!==active)?.id);
    const browser=chromium;
    const tab={id:++seq,agent,url,title:'',loading:true,error:'',log:[],events:new EventEmitter(),session:null,targetId,world:null,requests:new Map(),back:null,forward:null};
    tab.events.setMaxListeners(50);
    tab.send=async(method,params)=>{await tab.ready;return browser.send(method,params,tab.session);};
    tab.view={webContents:contentsFor(tab)};
    tabs.push(tab);
    tab.ready=(async()=>{
      const reuse=!targetId&&browser.blank;if(reuse)browser.blank=null;
      tab.targetId||=reuse||(await browser.send('Target.createTarget',{url:'about:blank'})).targetId;
      tab.session=(await browser.send('Target.attachToTarget',{targetId:tab.targetId,flatten:true})).sessionId;
      const send=(method,params)=>browser.send(method,params,tab.session);
      tab.frame=(await send('Page.getFrameTree')).frameTree.frame.id;
      await Promise.all([send('Page.enable'),send('Runtime.enable'),send('Network.enable'),send('Log.enable'),
        send('Emulation.setUserAgentOverride',{userAgent:browser.userAgent}),send('Emulation.setFocusEmulationEnabled',{enabled:true}),applySize(send)]);
    })();
    tab.ready.then(()=>{if(targetId){tab.loading=false;tab.events.emit('stopped');history(tab);}else navigate(tab,url);},error=>failed(tab,error.message));
    if(activate)select(tab.id);
    push();return tab;
  }
  function navigate(tab,url){
    Object.assign(tab,{loading:true,error:'',url});push();
    tab.send('Page.navigate',{url}).then(result=>{if(result.errorText&&result.errorText!=='net::ERR_ABORTED')failed(tab,result.errorText);else if(!result.loaderId||result.isDownload)loaded(tab);},error=>failed(tab,error.message));
  }
  function failed(tab,message){tab.loading=false;tab.error=message||'The page could not load.';tab.events.emit('failed',tab.error);push();cast();}
  function loaded(tab){tab.loading=false;tab.events.emit('stopped');history(tab);push();if(tab===casting)refresh(tab);}
  // Chromium does not always announce a title, so ask the page.
  const retitle=tab=>tab.view.webContents.executeJavaScriptInIsolatedWorld(0,[{code:'document.title'}]).then(title=>{title=String(title||'').slice(0,200);if(title!==tab.title){tab.title=title;push();}}).catch(()=>{});
  const titles=setInterval(()=>{if(casting&&!casting.loading&&!casting.error)retitle(casting);},1000);titles.unref();
  function history(tab){
    retitle(tab);
    tab.send('Page.getNavigationHistory').then(({currentIndex,entries})=>{
      // The first entry is the blank page every tab starts from.
      const usable=entry=>entry&&entry.url!=='about:blank'?entry.id:null;
      tab.back=usable(entries[currentIndex-1]);tab.forward=usable(entries[currentIndex+1]);push();
    }).catch(()=>{});
  }
  function select(id){if(!tabs.some(tab=>tab.id===id))return;active=id;push();cast();}
  function close(id){
    const index=tabs.findIndex(tab=>tab.id===id);if(index<0)return;
    const [tab]=tabs.splice(index,1),browser=chromium;
    tab.ready.catch(()=>{}).then(()=>browser?.send('Target.closeTarget',{targetId:tab.targetId})).catch(()=>{});
    if(active===id)active=tabs[Math.min(index,tabs.length-1)]?.id??null;
    push();cast();
  }

  function onEvent(method,params,session){
    if(method==='Target.targetCreated'){
      // A page opened by another page, for example with target="_blank".
      const info=params.targetInfo;
      if(info.type==='page'&&info.openerId&&tabs.some(t=>t.targetId===info.openerId)&&!tabs.some(t=>t.targetId===info.targetId))createTab(info.url,{targetId:info.targetId});
      return;
    }
    if(method==='Target.targetDestroyed'){const tab=tabs.find(t=>t.targetId===params.targetId);if(tab)close(tab.id);return;}
    if(method==='Browser.downloadWillBegin'){emit({type:'notice',text:`The server browser does not download files (${params.suggestedFilename}).`});return;}
    const tab=session&&tabs.find(t=>t.session===session);if(!tab)return;
    switch(method){
      case 'Page.frameStartedLoading':if(params.frameId===tab.frame){tab.loading=true;push();}break;
      case 'Page.frameStoppedLoading':if(params.frameId===tab.frame&&!tab.error)loaded(tab);break;
      case 'Page.frameNavigated':if(!params.frame.parentId){tab.frame=params.frame.id;tab.world=null;if(!params.frame.unreachableUrl){if(params.frame.url!==tab.url)tab.title='';tab.url=params.frame.url;}push();}break;
      case 'Page.navigatedWithinDocument':if(params.frameId===tab.frame){tab.url=params.url;history(tab);push();}break;
      case 'Runtime.executionContextsCleared':tab.world=null;break;
      case 'Inspector.targetCrashed':failed(tab,'This page stopped responding. Reload to try again.');break;
      case 'Page.screencastFrame':frame(tab,params);break;
      case 'Page.javascriptDialogOpening':dialog(tab,params);break;
      // The console, as the agent and the console button see it.
      case 'Runtime.consoleAPICalled':{
        const at=params.stackTrace?.callFrames?.[0];
        record(tab,params.type==='warning'?'warning':['error','assert'].includes(params.type)?'error':'info',params.args.map(arg=>arg.value!==undefined?(typeof arg.value==='object'?JSON.stringify(arg.value):arg.value):arg.description||arg.unserializableValue||arg.type).join(' '),at?.url,(at?.lineNumber??-1)+1);break;
      }
      case 'Runtime.exceptionThrown':{const d=params.exceptionDetails;record(tab,'error',d.exception?.description?.split('\n')[0]?`${d.text} ${d.exception.description.split('\n')[0]}`:`${d.text} ${d.exception?.value??''}`,d.url||d.stackTrace?.callFrames?.[0]?.url,d.lineNumber+1);break;}
      case 'Log.entryAdded':if(params.entry.source!=='network')record(tab,params.entry.level==='verbose'?'info':params.entry.level,params.entry.text,params.entry.url,params.entry.lineNumber);break;
      case 'Network.requestWillBeSent':
        // A new document in the tab starts a new log.
        if(params.type==='Document'&&params.frameId===tab.frame&&!params.redirectResponse){tab.log=[];tab.requests.clear();tab.error='';}
        if(tab.requests.size>2000)tab.requests.clear();
        tab.requests.set(params.requestId,params.request.url);break;
      case 'Network.responseReceived':if(params.response.status>=400)record(tab,'error',`Failed to load ${String(params.type).toLowerCase()}: ${params.response.url.slice(0,300)} (HTTP ${params.response.status})`);break;
      case 'Network.loadingFailed':if(!params.canceled&&params.errorText!=='net::ERR_ABORTED')record(tab,'error',`Failed to load ${String(params.type).toLowerCase()}: ${String(tab.requests.get(params.requestId)||'').slice(0,300)} (${params.errorText})`);break;
    }
  }
  // An open alert freezes the page. Show it to whoever is watching, or answer it.
  let dialogs=0;const waiting=new Map();
  function dialog(tab,{type,message,defaultPrompt}){
    record(tab,'info',`The page showed a ${type} dialog: ${message}`);
    const id=++dialogs,answer=(accept,text)=>{clearTimeout(waiting.get(id)?.timer);if(waiting.delete(id)||!watched)tab.send('Page.handleJavaScriptDialog',{accept,...(type==='prompt'&&accept?{promptText:text??defaultPrompt??''}:{})}).catch(()=>{});};
    const watched=type!=='beforeunload'&&active===tab.id&&[...viewers].some(v=>v.watching);
    if(!watched)return answer(type==='alert'||type==='beforeunload');
    waiting.set(id,{answer,timer:setTimeout(()=>answer(type==='alert'),12000)});
    emit({type:'dialog',id,kind:type,message:String(message).slice(0,2000),value:defaultPrompt||''});
  }

  // --- Picture ---
  const applySize=send=>Promise.all([
    send('Emulation.setDeviceMetricsOverride',{width:size.width,height:size.height,deviceScaleFactor:size.scale,mobile:false}),
    send('Emulation.setTouchEmulationEnabled',{enabled:!!size.touch,maxTouchPoints:size.touch?5:1})]);
  function resize(next){
    const value={width:Math.round(clamp(next?.width,200,2560,0)),height:Math.round(clamp(next?.height,200,1600,0)),scale:clamp(next?.scale,1,2,1),touch:!!next?.touch};
    if(!value.width||!value.height||JSON.stringify(value)===JSON.stringify(size))return;
    size=value;
    for(const tab of tabs)applySize(tab.send.bind(tab)).catch(()=>{});
    if(casting){const tab=casting;casting=null;tab.send('Page.stopScreencast').catch(()=>{});}
    cast();
  }
  // Streams the active tab while at least one device watches it.
  function cast(){
    const want=[...viewers].some(v=>v.watching)?current():null;
    if(want===casting)return;
    if(casting){const old=casting;old.send('Page.stopScreencast').catch(()=>{});}
    casting=want||null;
    if(!want)return;
    want.send('Page.bringToFront').catch(()=>{});
    want.send('Page.startScreencast',{format:'jpeg',quality:70,maxWidth:Math.round(size.width*size.scale),maxHeight:Math.round(size.height*size.scale)}).catch(()=>{});
    refresh(want);
  }
  let lastFrame=0;
  function frame(tab,{data,sessionId}){
    // Waiting before the confirmation limits the stream to about 20 pictures per second.
    const wait=Math.max(0,50-(Date.now()-lastFrame));
    setTimeout(()=>{lastFrame=Date.now();tab.send('Page.screencastFrameAck',{sessionId}).catch(()=>{});},wait);
    if(tab!==casting||tab.id!==active)return;
    const picture=Buffer.from(data,'base64');
    for(const viewer of viewers)if(viewer.watching){viewer.next=picture;deliver(viewer);}
  }
  // Each device confirms a picture before it gets the next one, so a slow phone skips pictures instead of lagging.
  function deliver(viewer){
    if(viewer.sending||!viewer.next||viewer.ws.readyState!==1)return;
    viewer.sending=true;const picture=viewer.next;viewer.next=null;viewer.ws.send(picture);
  }

  // --- Stand-in for Electron's webContents, as far as browser-agent.cjs uses it ---
  function contentsFor(tab){
    const modifiers=0;
    async function evaluate(code){
      for(let attempt=0;;attempt++){
        tab.world||=(await tab.send('Page.createIsolatedWorld',{frameId:tab.frame,worldName:WORLD})).executionContextId;
        try{
          const {result,exceptionDetails}=await tab.send('Runtime.evaluate',{expression:code,contextId:tab.world,returnByValue:true,awaitPromise:true});
          if(exceptionDetails)throw new Error(exceptionDetails.exception?.description||exceptionDetails.text);
          return result.value;
        }catch(error){if(attempt||!/context/i.test(error.message))throw error;tab.world=null;}
      }
    }
    return {
      getURL:()=>tab.url,getTitle:()=>tab.title,isLoading:()=>tab.loading,isDestroyed:()=>!tabs.includes(tab),
      executeJavaScriptInIsolatedWorld:(_world,[{code}])=>evaluate(code),
      insertText:text=>tab.send('Input.insertText',{text}).catch(()=>{}),
      sendInputEvent(event){
        let params;
        if(event.type.startsWith('mouse')){
          const down=event.type==='mouseDown';
          params=['Input.dispatchMouseEvent',{type:{mouseMove:'mouseMoved',mouseDown:'mousePressed',mouseUp:'mouseReleased'}[event.type],x:event.x,y:event.y,button:event.button||'none',buttons:down?1:0,clickCount:event.clickCount||0,modifiers}];
        }else if(event.type==='char')params=['Input.dispatchKeyEvent',{type:'char',text:event.keyCode,unmodifiedText:event.keyCode}];
        else{const letter=event.keyCode.toUpperCase(),[key,code,name]=KEYS[event.keyCode]||[event.keyCode,letter.charCodeAt(0),(/\d/.test(letter)?'Digit':'Key')+letter];params=['Input.dispatchKeyEvent',{type:event.type==='keyDown'?'rawKeyDown':'keyUp',key,code:name||key,windowsVirtualKeyCode:code}];}
        tab.send(...params).catch(()=>{});
      },
      async capturePage(){
        const scale=Math.min(1,1280/size.width)/size.scale;
        await tab.send('Page.bringToFront');
        const metrics=await tab.send('Page.getLayoutMetrics'),view=metrics.cssVisualViewport;
        const {data}=await tab.send('Page.captureScreenshot',{format:'jpeg',quality:72,clip:{x:view.pageX,y:view.pageY,width:view.clientWidth,height:view.clientHeight,scale}});
        return {isEmpty:()=>!data,getSize:()=>({width:Math.min(1280,size.width)}),toJPEG:()=>Buffer.from(data,'base64')};
      }
    };
  }
  function waitForLoad(tab,signal){
    return new Promise((resolve,reject)=>{
      if(tab.error)return reject(new Error(tab.error));
      const done=()=>{cleanup();setTimeout(resolve,400);},fail=message=>{cleanup();reject(new Error(message));};
      const aborted=()=>{cleanup();reject(signal.reason||new Error('The page took too long to load.'));};
      const cleanup=()=>{tab.events.off('stopped',done);tab.events.off('failed',fail);signal?.removeEventListener('abort',aborted);};
      if(!tab.loading)return setTimeout(resolve,400);
      tab.events.on('stopped',done);tab.events.on('failed',fail);signal?.addEventListener('abort',aborted,{once:true});
    });
  }
  const agentActions=createBrowserAgent({getActiveTab:current,createTab,waitForLoad,reveal:()=>emit({type:'reveal'}),isAttached:()=>true,forceShow:()=>{}});

  // --- Commands from the Browser tab ---
  async function run(name,arg,viewer){
    if(name==='hide'||name==='bounds'||name==='state'){
      if(name==='hide'&&viewer)viewer.watching=false;
      if(name==='bounds'&&viewer?.watching)resize(arg);
      cast();return name==='bounds'?null:state();
    }
    await ensure();
    const tab=current();
    switch(name){
      case 'show':if(viewer)viewer.watching=true;resize(arg);if(!tabs.length)createTab(HOME);cast();if(viewer&&casting)refresh(casting);return state();
      case 'navigate':{const url=normalizeAddress(arg);if(!tab)createTab(url);else{tab.agent=false;navigate(tab,url);}return state();}
      case 'new-tab':createTab(arg?normalizeAddress(arg):HOME);return state();
      case 'close-tab':close(arg??active);return state();
      case 'select-tab':select(Number(arg));return state();
      case 'back':case 'forward':if(tab?.[name])await tab.send('Page.navigateToHistoryEntry',{entryId:tab[name]});return null;
      case 'reload':if(tab){if(tab.error)navigate(tab,tab.url);else await tab.send('Page.reload');}return null;
      case 'stop':await tab?.send('Page.stopLoading');return null;
      case 'devtools':return {type:'console',title:tab?.title||'',entries:tab?.log||[]};
      case 'copy':return tab?tab.view.webContents.executeJavaScriptInIsolatedWorld(0,[{code:'String(getSelection())'}]):'';
      case 'read':if(!tab||!/^(https?|file):/i.test(tab.url))throw new Error('Open a web page in the JoltDesk browser first.');return tab.view.webContents.executeJavaScriptInIsolatedWorld(0,[{code:`(${readDocument})(30000)`}]);
      default:throw new Error('Unknown browser command.');
    }
  }
  // A still page sends no pictures by itself, so one is taken when a device starts watching,
  // when the stream restarts and when a page has loaded.
  function refresh(tab){
    tab.send('Page.captureScreenshot',{format:'jpeg',quality:70}).then(({data})=>{const picture=Buffer.from(data,'base64');for(const viewer of viewers)if(viewer.watching&&tab===casting){viewer.next=picture;deliver(viewer);}}).catch(()=>{});
  }
  function input(message){
    const tab=current();if(!tab||tab.error)return;
    touch();
    const modifiers=clamp(message.modifiers,0,15,0)|0,x=clamp(message.x,0,size.width,0),y=clamp(message.y,0,size.height,0);
    const send=(method,params)=>tab.send(method,params).catch(()=>{});
    if(message.kind==='mouse'&&['mousePressed','mouseReleased','mouseMoved'].includes(message.event))send('Input.dispatchMouseEvent',{type:message.event,x,y,modifiers,button:['none','left','middle','right'].includes(message.button)?message.button:'none',buttons:clamp(message.buttons,0,7,0)|0,clickCount:clamp(message.clicks,0,3,0)|0});
    else if(message.kind==='wheel')send('Input.dispatchMouseEvent',{type:'mouseWheel',x,y,modifiers,deltaX:clamp(message.dx,-3000,3000,0),deltaY:clamp(message.dy,-3000,3000,0)});
    else if(message.kind==='touch'&&['touchStart','touchMove','touchEnd','touchCancel'].includes(message.event)&&Array.isArray(message.points))send('Input.dispatchTouchEvent',{type:message.event,modifiers,touchPoints:message.points.slice(0,5).map(p=>({x:clamp(p.x,0,size.width,0),y:clamp(p.y,0,size.height,0),id:clamp(p.id,0,1e9,0)}))});
    else if(message.kind==='key'&&['keyDown','keyUp'].includes(message.event)){
      const text=message.event==='keyDown'&&typeof message.text==='string'?message.text.slice(0,8):undefined;
      send('Input.dispatchKeyEvent',{type:message.event==='keyDown'&&!text?'rawKeyDown':message.event,modifiers,key:String(message.key||'').slice(0,40),code:String(message.code||'').slice(0,40),windowsVirtualKeyCode:clamp(message.keyCode,0,255,0)|0,autoRepeat:!!message.repeat,...(text?{text,unmodifiedText:text}:{})});
    }
    else if(message.kind==='text'&&typeof message.text==='string')send('Input.insertText',{text:message.text.slice(0,20000)});
  }
  function connect(ws){
    const viewer={ws,watching:false,sending:false,next:null};viewers.add(viewer);
    ws.send(JSON.stringify(state()));
    ws.on('close',()=>{viewers.delete(viewer);touch();cast();});
    ws.on('message',async raw=>{
      let message;try{message=JSON.parse(raw);}catch{return;}
      if(message.type==='ack'){viewer.sending=false;deliver(viewer);}
      else if(message.type==='input')input(message);
      else if(message.type==='dialog')waiting.get(message.id)?.answer(message.accept===true,typeof message.text==='string'?message.text.slice(0,2000):undefined);
      else if(message.type==='command'){
        let reply;try{reply={result:await run(String(message.name),message.arg,viewer)};}catch(error){reply={error:error.message};}
        if(ws.readyState===1)ws.send(JSON.stringify({type:'reply',id:message.id,...reply}));
      }
    });
  }

  // Web search and page reading: the server fetches the page, and a blank tab with no network
  // in a separate, temporary profile parses it. Nothing in the fetched page runs.
  async function parse(page,search){
    await ensure();
    const browser=chromium,{browserContextId}=await browser.send('Target.createBrowserContext');
    try{
      const {targetId}=await browser.send('Target.createTarget',{url:'about:blank',browserContextId});
      const {sessionId}=await browser.send('Target.attachToTarget',{targetId,flatten:true});
      await browser.send('Network.enable',{},sessionId);
      await browser.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0},sessionId);
      const {result,exceptionDetails}=await browser.send('Runtime.evaluate',{expression:`(${parsePage})(${JSON.stringify(page.html)},${JSON.stringify(page.url)},${Boolean(search)})`,returnByValue:true},sessionId);
      if(exceptionDetails)throw new Error('The page could not be read.');
      return result.value;
    }finally{browser.send('Target.disposeBrowserContext',{browserContextId}).catch(()=>{});}
  }

  return {
    available:!!executable,connect,run,parse,webTools:webToolsWith(parse),
    async agent(kind,input,signal,options={}){
      await ensure();
      try{return await agentActions(kind,input,signal,{...options,checkPublic});}finally{touch();}
    },
    get running(){return !!chromium;},
    close(){closed=true;clearInterval(idle);clearInterval(titles);for(const viewer of viewers)viewer.ws.close();chromium?.close();}
  };
}
