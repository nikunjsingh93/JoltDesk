// Hosted mode: the Browser tab shows the server's Chromium. This file gives browser-panel.mjs
// the same `joltBrowser` bridge as the desktop app, draws the streamed pictures, and sends
// mouse, touch and keyboard input back. It loads before app.js.
const $=s=>document.querySelector(s);
const listeners=new Set(),waiting=new Map(),queue=[];
const viewport=$('#browser-viewport'),canvas=document.createElement('canvas'),keys=document.createElement('textarea');
const touchScreen=matchMedia('(pointer: coarse)').matches;
let socket=null,seq=0,delay=1000,timer=0,state={tabs:[],active:null},shown=null;

// --- Connection ---
const bounds=rect=>({width:rect?.width,height:rect?.height,scale:Math.min(2,devicePixelRatio||1),touch:touchScreen});
const post=message=>{if(socket?.readyState===1)socket.send(JSON.stringify(message));};
function connect(){
  clearTimeout(timer);
  const next=socket=new WebSocket(`${location.origin.replace('http','ws')}/browser?token=${encodeURIComponent(window.BOLT_TOKEN)}`);
  next.binaryType='blob';
  next.onopen=()=>{
    delay=1000;
    for(const item of queue.splice(0))next.send(item);
    // After a lost connection, continue showing the page.
    if(shown&&!waiting.size)command('show',shown).catch(()=>{});
  };
  next.onmessage=event=>typeof event.data==='string'?receive(JSON.parse(event.data)):draw(event.data,next);
  next.onclose=()=>{
    if(socket!==next)return;
    for(const wait of waiting.values())wait.reject(new Error('The connection to the server was lost.'));waiting.clear();queue.length=0;
    timer=setTimeout(connect,delay);delay=Math.min(delay*2,15000);
  };
}
function command(name,arg){
  if(name==='show'||name==='bounds'){shown=arg;arg=bounds(arg);}
  if(name==='hide')shown=null;
  if(name==='open-external'){const tab=state.tabs.find(t=>t.id===state.active);if(tab)window.open(tab.url,'_blank','noopener');return Promise.resolve(null);}
  return new Promise((resolve,reject)=>{
    const id=++seq,text=JSON.stringify({type:'command',id,name,arg});waiting.set(id,{resolve,reject});
    if(socket?.readyState===1)socket.send(text);else queue.push(text);
  }).then(result=>{if(result?.type==='state')track(result);if(result?.type==='console'){showConsole(result);return null;}return result;});
}
function receive(message){
  if(message.type==='reply'){
    const wait=waiting.get(message.id);waiting.delete(message.id);
    if(wait)message.error?wait.reject(new Error(message.error)):wait.resolve(message.result);
    return;
  }
  if(message.type==='state')track(message);
  // On a narrow screen the panel covers the chat, so the agent does not open it there.
  if(message.type==='reveal'&&innerWidth<1100)return;
  if(message.type==='dialog'){
    const text=message.message||'This page asks for an answer.';
    const answer=message.kind==='alert'?(window.alert(text),true):message.kind==='prompt'?window.prompt(text,message.value):window.confirm(text);
    post({type:'dialog',id:message.id,accept:answer!==null&&answer!==false,...(typeof answer==='string'?{text:answer}:{})});return;
  }
  for(const listener of listeners)listener(message);
}
function track(next){
  if(next.active!==state.active)canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);
  state=next;canvas.hidden=!state.tabs.length||!!state.tabs.find(t=>t.id===state.active)?.error;
}

// --- Picture ---
canvas.className='browser-screen';canvas.hidden=true;canvas.setAttribute('role','img');canvas.setAttribute('aria-label','Page shown by the server browser');
async function draw(blob,from){
  try{
    const picture=await createImageBitmap(blob);
    if(canvas.width!==picture.width||canvas.height!==picture.height){canvas.width=picture.width;canvas.height=picture.height;}
    canvas.getContext('2d').drawImage(picture,0,0);picture.close();
  }catch{}finally{if(from.readyState===1)from.send('{"type":"ack"}');}
}

// --- Input ---
// The hidden field takes the keyboard, so pasting, other alphabets and phone keyboards work.
const FILL='\u200b\u200b';
keys.className='browser-keys';keys.value=FILL;keys.setAttribute('aria-label','Type into the page');
for(const [name,value] of [['autocapitalize','off'],['autocomplete','off'],['autocorrect','off'],['spellcheck','false'],['tabindex','-1']])keys.setAttribute(name,value);
const input=message=>post({type:'input',...message});
const modifiers=e=>(e.altKey?1:0)|(e.ctrlKey?2:0)|(e.metaKey?4:0)|(e.shiftKey?8:0);
const point=e=>{const r=canvas.getBoundingClientRect();return {x:Math.round((e.clientX-r.left)*10)/10,y:Math.round((e.clientY-r.top)*10)/10};};
const BUTTONS=['left','middle','right'];
let moving=null;
canvas.addEventListener('pointerdown',e=>{
  if(e.pointerType==='touch')return;
  e.preventDefault();canvas.setPointerCapture(e.pointerId);keys.focus({preventScroll:true});
  input({kind:'mouse',event:'mousePressed',...point(e),button:BUTTONS[e.button],buttons:e.buttons,clicks:clicks(e),modifiers:modifiers(e)});
});
canvas.addEventListener('pointerup',e=>{if(e.pointerType!=='touch')input({kind:'mouse',event:'mouseReleased',...point(e),button:BUTTONS[e.button],buttons:e.buttons,clicks:last.count,modifiers:modifiers(e)});});
canvas.addEventListener('pointermove',e=>{
  if(e.pointerType==='touch')return;
  const first=!moving;moving={kind:'mouse',event:'mouseMoved',...point(e),button:e.buttons&1?'left':e.buttons&2?'right':e.buttons&4?'middle':'none',buttons:e.buttons,modifiers:modifiers(e)};
  if(first)requestAnimationFrame(()=>{input(moving);moving=null;});
});
const last={time:0,x:0,y:0,count:0};
function clicks(e){
  const again=e.timeStamp-last.time<500&&Math.abs(e.clientX-last.x)<5&&Math.abs(e.clientY-last.y)<5;
  Object.assign(last,{time:e.timeStamp,x:e.clientX,y:e.clientY,count:again?last.count%3+1:1});return last.count;
}
canvas.addEventListener('contextmenu',e=>e.preventDefault());
canvas.addEventListener('wheel',e=>{e.preventDefault();const unit=e.deltaMode===1?16:e.deltaMode===2?canvas.clientHeight:1;input({kind:'wheel',...point(e),dx:e.deltaX*unit,dy:e.deltaY*unit,modifiers:modifiers(e)});},{passive:false});
for(const [type,event] of [['touchstart','touchStart'],['touchmove','touchMove'],['touchend','touchEnd'],['touchcancel','touchCancel']])canvas.addEventListener(type,e=>{
  e.preventDefault();
  input({kind:'touch',event,points:[...e.targetTouches].map(t=>({...point(t),id:t.identifier})),modifiers:modifiers(e)});
},{passive:false});

const LOCAL=/^[rtwnl]$/i; // Left to the user's own browser with Ctrl.
const held=new Set();
const key=(event,e,text)=>input({kind:'key',event,key:e.key,code:e.code,keyCode:e.keyCode,repeat:e.repeat,modifiers:modifiers(e),text});
keys.addEventListener('keydown',e=>{
  if(e.isComposing||e.keyCode===229||e.key==='Unidentified')return;
  const command=(e.ctrlKey||e.metaKey)&&!e.altKey;
  // The app's own shortcuts must not react while typing in the page.
  e.stopPropagation();
  if(command&&(LOCAL.test(e.key)||/^v$/i.test(e.key)))return;
  if(command&&/^[cx]$/i.test(e.key)){copy(/^x$/i.test(e.key),e);e.preventDefault();return;}
  e.preventDefault();held.add(e.code);
  key('keyDown',e,command?undefined:e.key==='Enter'?'\r':[...e.key].length===1?e.key:undefined);
});
keys.addEventListener('keyup',e=>{if(held.delete(e.code)){e.stopPropagation();key('keyUp',e);}});
// A key released elsewhere would stay pressed in a game.
keys.addEventListener('blur',()=>{for(const code of held)input({kind:'key',event:'keyUp',key:code.replace(/^Key/,'').toLowerCase(),code,keyCode:0});held.clear();});
keys.addEventListener('paste',e=>{e.preventDefault();e.stopPropagation();input({kind:'text',text:e.clipboardData.getData('text/plain')});});
// Phone keyboards report only what changed in the field.
const press=(name,keyCode)=>{for(const event of ['keyDown','keyUp'])input({kind:'key',event,key:name,code:name,keyCode,...(name==='Enter'&&event==='keyDown'?{text:'\r'}:{})});};
function changed(e){
  if(e.isComposing)return;
  if(e.inputType?.startsWith('delete'))press('Backspace',8);
  else if(e.inputType==='insertLineBreak')press('Enter',13);
  else{const text=keys.value.replaceAll('\u200b','');if(text)input({kind:'text',text});}
  keys.value=FILL;keys.setSelectionRange(FILL.length,FILL.length);
}
keys.addEventListener('input',changed);
keys.addEventListener('compositionend',()=>changed({}));
async function copy(cut){
  const text=await command('copy').catch(()=>'');
  if(cut)for(const event of ['keyDown','keyUp'])input({kind:'key',event,key:'x',code:'KeyX',keyCode:88,modifiers:2});
  if(!text)return;
  try{await navigator.clipboard.writeText(text);}
  catch{
    // Without HTTPS the clipboard API is missing, so copy from a field.
    const field=document.createElement('textarea');field.value=text;field.className='browser-keys';document.body.append(field);field.select();document.execCommand('copy');field.remove();keys.focus({preventScroll:true});
  }
}

// --- Console ---
const log=document.createElement('dialog');log.id='browser-console';log.setAttribute('aria-labelledby','browser-console-title');
log.innerHTML='<div class="dialog-top"><h2 id="browser-console-title">Console</h2><button type="button" class="icon" aria-label="Close">✕</button></div><div id="browser-console-list"></div>';
log.querySelector('button').onclick=()=>log.close();
function showConsole({entries}){
  const list=log.querySelector('#browser-console-list');list.replaceChildren();
  for(const entry of entries){
    const row=document.createElement('p');row.className='console-'+entry.level;row.textContent=entry.text;
    if(entry.source){const at=document.createElement('small');at.textContent=entry.source+(entry.line>0?':'+entry.line:'');row.append(at);}
    list.append(row);
  }
  if(!entries.length)list.textContent='No messages since this page loaded.';
  log.showModal();
}

viewport.append(canvas,keys);document.body.append(log);
if(touchScreen){
  const button=document.createElement('button');button.id='browser-keyboard';button.className='icon';button.textContent='⌨';button.title='Keyboard';button.setAttribute('aria-label','Show the keyboard');
  button.onclick=()=>{keys.focus({preventScroll:true});keys.setSelectionRange(FILL.length,FILL.length);};
  $('#browser-attach').before(button);
}
window.joltBrowser={command,onEvent:listener=>{listeners.add(listener);}};
connect();
