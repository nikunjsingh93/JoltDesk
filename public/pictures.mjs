// Pictures a model server made. A reply names one as ![…](http://host/images/<32 hex>.png).
// Only the id is used: the picture comes from the chat's own server through the local API,
// and every other image in a reply stays blocked.
const LINK=/^https?:\/\/[^\/\\?#\s@]+\/images\/([0-9a-f]{32})\.png$/,ID=/^[0-9a-f]{32}$/;
export const pictureId=href=>LINK.exec(String(href??''))?.[1]||null;

// Puts an empty placeholder where the picture goes, before the HTML is sanitized.
export function pictureRenderer(marked){
  const renderer=new marked.Renderer(),image=renderer.image;
  renderer.image=function(token){const id=pictureId(token.href);return id?`<span class="server-picture" data-picture="${id}"></span>`:image.call(this,token);};
  return renderer;
}

// The server reports its progress as thinking text: "Making the picture.", then lines like
// "Step 2 of 4, about 40 s left". Songs start with "Writing the song." (its lyrics) or "Making the song.".
// Ordinary thinking that mentions a step is left alone. Models do think "Writing the song needs…",
// so a song line must be the whole sentence.
const START=/^\w+ing (?:the|a|your) picture\b/i,SONG=/^(\w+ing) the song\.$/i,STEP=/^Step (\d+) of (\d+)(?:\s*[,.:;]\s*(.*))?$/i;
export function pictureProgress(message){
  const content=Array.isArray(message?.content)?message.content:[];
  if(!message?.live||content.some(b=>b?.type==='toolCall'||b?.type==='text'&&b.text?.trim()))return null;
  const lines=content.filter(b=>b?.type==='thinking').map(b=>b.thinking||'').join('\n').split(/\n|(?<=\S)(?=Step \d+ of \d+|Making the song\.)/).map(line=>line.trim()).filter(Boolean);
  if(!lines.length||![START,SONG,STEP].some(pattern=>pattern.test(lines[0])))return null;
  const song=SONG.test(lines[0])?{song:true}:{},writing=/^writing$/i.test(SONG.exec(lines.findLast(line=>SONG.test(line))||'')?.[1]||'');
  const step=STEP.exec(lines.findLast(line=>STEP.test(line))||''),done=Number(step?.[1]||0),total=Number(step?.[2]||0);
  if(!done||!total)return {fraction:0,label:writing?'Writing the lyrics':'Starting',left:'',...song};
  const left=/^(.*\d.*\bleft)\b/i.exec(step[3]||'')?.[1]||'';
  return {fraction:Math.min(1,done/total),label:done>=total?'Finishing':`Step ${done} of ${total}`,left,...song};
}
export function paintPictureProgress(message,el){
  let bar=el.querySelector(':scope > .picture-progress');const progress=pictureProgress(message);
  if(!progress){bar?.remove();return;}
  if(!bar){
    bar=document.createElement('div');bar.className='picture-progress';
    bar.innerHTML='<div class="picture-progress-text"><span></span><span></span></div><div class="picture-progress-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100"><div></div></div>';
    el.querySelector('.blocks').after(bar);
  }
  const [label,left]=bar.querySelectorAll('span'),track=bar.querySelector('[role=progressbar]'),percent=Math.round(progress.fraction*100);
  track.setAttribute('aria-label',progress.song?'Song progress':'Picture progress');
  if(label.textContent!==progress.label)label.textContent=progress.label;
  if(left.textContent!==progress.left)left.textContent=progress.left;
  track.setAttribute('aria-valuenow',percent);track.setAttribute('aria-valuetext',[progress.label,progress.left].filter(Boolean).join(', '));track.firstChild.style.width=percent+'%';
}

export function saveBlob(blob,name){
  const link=document.createElement('a'),url=URL.createObjectURL(blob);
  link.href=url;link.download=name;document.body.append(link);link.click();link.remove();
  setTimeout(()=>URL.revokeObjectURL(url),60000);
}

const KEPT=24;
export function initPictures({chatId,token,toast,unauthorized}){
  const entries=new Map(),dialog=document.querySelector('#picture-dialog');let shown=null;
  const keyOf=id=>chatId()+'/'+id;
  const button=(action,label)=>{const b=document.createElement('button');b.type='button';b.dataset.pictureAction=action;b.textContent=label;return b;};
  function paint(node,entry){
    node.dataset.state=entry.state;
    if(entry.state!=='ready'){
      const text=document.createElement('span');text.className='picture-note';text.setAttribute('role','status');
      text.textContent=entry.state==='loading'?'Loading picture…':entry.message;
      node.replaceChildren(text,...(entry.state==='failed'?[button('retry','Try again')]:[]));return;
    }
    const open=button('open',''),img=document.createElement('img'),actions=document.createElement('span');
    open.className='picture-open';open.title='Enlarge';open.setAttribute('aria-label','Enlarge picture');
    img.alt='Generated picture';img.onerror=()=>settle(entry,{state:'failed',message:'This picture is damaged and cannot be shown.'});
    img.src=entry.url;open.append(img);
    actions.className='picture-actions';actions.append(button('save','Save'),button('copy','Copy'));
    node.replaceChildren(open,actions);
  }
  // The reply may have been drawn again meanwhile, so look the placeholders up when the state changes.
  function settle(entry,change){
    Object.assign(entry,change);
    if(entries.get(entry.key)!==entry||entry.key!==keyOf(entry.id))return;
    for(const node of document.querySelectorAll(`#messages .server-picture[data-picture="${entry.id}"]`))paint(node,entry);
  }
  async function load(entry,chat){
    try{
      const response=await fetch(`/api/chats/${encodeURIComponent(chat)}/pictures/${entry.id}`,{headers:{'X-Bolt-Token':token}});
      if(response.status===401)unauthorized?.();
      if(!response.ok)throw new Error((await response.json().catch(()=>({}))).error||'The picture could not be loaded.');
      const blob=new Blob([await response.arrayBuffer()],{type:'image/png'});
      // The page's policy allows data: images, so it does not have to be loosened for blob:.
      const url=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(reader.result);reader.onerror=()=>reject(reader.error);reader.readAsDataURL(blob);});
      settle(entry,{state:'ready',blob,url});
    }catch(error){settle(entry,{state:'failed',message:error instanceof TypeError?'The picture could not be loaded.':error.message});}
  }
  function entryFor(id){
    const key=keyOf(id);let entry=entries.get(key);
    if(entry)entries.delete(key);
    else{entry={key,id,state:'loading'};load(entry,chatId());}
    entries.set(key,entry);
    // Pictures of the open chat stay, however many it has.
    for(const old of entries.keys()){if(entries.size<=KEPT)break;if(!old.startsWith(chatId()+'/'))entries.delete(old);}
    return entry;
  }
  // Fills the placeholders of a freshly rendered reply. A loaded picture is drawn at once,
  // so a reply that is still streaming does not flicker or load it again.
  function fill(root){
    for(const node of root.querySelectorAll('.server-picture')){
      if(ID.test(node.dataset.picture||''))paint(node,entryFor(node.dataset.picture));else node.remove();
    }
  }
  async function copy(entry){
    if(!navigator.clipboard?.write||!window.ClipboardItem){toast('Copying pictures needs a secure (HTTPS) connection. Use Save instead.');return;}
    try{await navigator.clipboard.write([new ClipboardItem({'image/png':entry.blob})]);toast('Picture copied.');}
    catch{toast('The picture could not be copied. Use Save instead.');}
  }
  function act(action,entry){
    if(action==='retry'){entries.delete(entry.key);const next=entryFor(entry.id);settle(next,{});return;}
    if(entry.state!=='ready')return;
    if(action==='open'){shown=entry;dialog.querySelector('img').src=entry.url;dialog.showModal();}
    if(action==='save')saveBlob(entry.blob,`picture-${entry.id.slice(0,8)}.png`);
    if(action==='copy')copy(entry);
  }
  document.querySelector('#messages').addEventListener('click',event=>{
    const target=event.target.closest('[data-picture-action]'),id=target?.closest('.server-picture')?.dataset.picture;
    if(!id||!ID.test(id))return;
    event.preventDefault();act(target.dataset.pictureAction,entryFor(id));
  });
  dialog.addEventListener('click',event=>{
    const action=event.target.closest('[data-picture-action]')?.dataset.pictureAction;
    if(action&&shown)act(action,shown);
    else if(event.target===dialog||event.target.tagName==='IMG')dialog.close();
  });
  dialog.addEventListener('close',()=>{shown=null;dialog.querySelector('img').removeAttribute('src');});
  return {fill,
    // Opening a chat tries pictures that failed again.
    retryFailed(){for(const [key,entry] of entries)if(entry.state==='failed')entries.delete(key);}};
}
