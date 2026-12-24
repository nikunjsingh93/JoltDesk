// Songs a model server made. A reply names one as [song](http://host/audio/<32 hex>.mp3).
// As with pictures, only the id is used: the song comes from the chat's own server through the
// local API and plays from a blob: URL, which also makes seeking work without Range requests.
import {saveBlob} from './pictures.mjs';
const LINK=/^https?:\/\/[^\/\\?#\s@]+\/audio\/([0-9a-f]{32})\.mp3$/,ID=/^[0-9a-f]{32}$/;
export const songId=href=>LINK.exec(String(href??''))?.[1]||null;

// Puts an empty placeholder where the player goes, before the HTML is sanitized.
export function songRenderer(renderer){
  const link=renderer.link;
  renderer.link=function(token){const id=songId(token.href);return id?`<span class="server-song" data-song="${id}"></span>`:link.call(this,token);};
  return renderer;
}
export const clock=seconds=>{const s=Math.max(0,Math.floor(Number(seconds)||0));return `${Math.floor(s/60)}:${String(s%60).padStart(2,'0')}`;};
export function songFile(title,id){
  const name=String(title||'').replace(/[<>:"/\\|?*\u0000-\u001f\u007f]+/g,' ').replace(/\s+/g,' ').trim().slice(0,100).replace(/^[. ]+|[. ]+$/g,'');
  return (name||`song-${id.slice(0,8)}`)+'.mp3';
}
// The title is the paragraph of only bold text between the player and the style, tempo and lyrics.
function titleAfter(node){
  let block=node;while(block.parentElement&&!block.parentElement.classList.contains('answer-markdown'))block=block.parentElement;
  for(let next=block.nextElementSibling;next;next=next.nextElementSibling){
    if(next.querySelector('.server-song')||/^\s*(?:Style:|Tempo:|\[)/.test(next.textContent))break;
    if(next.nodeName==='P'&&next.childNodes.length===1&&next.firstChild.nodeName==='STRONG')return next.textContent;
  }
  return '';
}

const PLAY='<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><path d="M8 5.2v13.6a.8.8 0 0 0 1.2.7l10.6-6.8a.8.8 0 0 0 0-1.4L9.2 4.5a.8.8 0 0 0-1.2.7Z"/></svg>';
const PAUSE='<svg viewBox="0 0 24 24" width="18" height="18" fill="currentColor" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1"/><rect x="14" y="5" width="4" height="14" rx="1"/></svg>';
export function initSongs({chatId,chatExists,token,toast,unauthorized}){
  // Each entry owns its audio outside the page, so drawing a reply again never touches the sound.
  const entries=new Map(),root=document.querySelector('#messages');
  const keyOf=id=>chatId()+'/'+id;
  const playing=entry=>!!entry.audio&&!entry.audio.paused&&!entry.audio.ended;
  const button=(action,label)=>{const b=document.createElement('button');b.type='button';b.dataset.songAction=action;b.textContent=label;return b;};
  // Shows only what the entry holds. A player drawn again is then equal to the one on the page,
  // which stays there with its keyboard focus while the reply streams on.
  function paint(node,entry){
    if(entry.state!=='ready'){
      node.dataset.state=entry.state;node.removeAttribute('role');node.removeAttribute('aria-label');
      const text=document.createElement('span');text.className='song-note';text.setAttribute('role','status');
      text.textContent=entry.state==='loading'?'Loading song…':entry.message;
      node.replaceChildren(text,...(entry.state==='failed'?[button('retry','Try again')]:[]));return;
    }
    if(node.dataset.state!=='ready'){
      node.dataset.state='ready';node.setAttribute('role','group');node.setAttribute('aria-label','Song player');
      const play=button('play',''),seek=document.createElement('input'),time=document.createElement('span');
      play.className='song-play';seek.type='range';seek.className='song-seek';seek.min='0';seek.step='1';seek.setAttribute('aria-label','Position in the song');time.className='song-time';
      node.replaceChildren(play,seek,time,button('save','Save'));
    }
    const {time,length}=entry,on=String(playing(entry)),play=node.querySelector('.song-play'),seek=node.querySelector('.song-seek'),label=node.querySelector('.song-time');
    if(play.dataset.playing!==on){play.dataset.playing=on;play.innerHTML=on==='true'?PAUSE:PLAY;play.title=on==='true'?'Pause':'Play';play.setAttribute('aria-label',on==='true'?'Pause song':'Play song');}
    const max=String(Math.max(1,Math.floor(length))),text=`${clock(time)} / ${clock(length)}`;
    if(seek.max!==max)seek.max=max;
    seek.value=String(Math.floor(time));
    if(label.textContent!==text){label.textContent=text;seek.setAttribute('aria-valuetext',`${clock(time)} of ${clock(length)}`);}
  }
  function update(entry){
    if(entries.get(entry.key)!==entry||entry.key!==keyOf(entry.id))return;
    for(const node of root.querySelectorAll(`.server-song[data-song="${entry.id}"]`))paint(node,entry);
  }
  function drop(entry){
    entries.delete(entry.key);entry.cancel.abort();
    const {audio,url}=entry;entry.audio=null;
    if(audio){audio.pause();audio.removeAttribute('src');audio.load();}
    if(url)URL.revokeObjectURL(url);
  }
  // Frees songs of chats that are not open. One that plays goes on until it is paused or ends.
  function release(){
    for(const entry of [...entries.values()])if(!entry.key.startsWith(chatId()+'/')&&(!playing(entry)||!chatExists(entry.chat)))drop(entry);
  }
  function ready(entry,blob){
    const audio=new Audio(),url=URL.createObjectURL(blob);
    Object.assign(entry,{blob,url,audio});audio.preload='metadata';
    const follow=()=>{
      if(entry.audio!==audio)return;
      entry.time=audio.currentTime;if(Number.isFinite(audio.duration))entry.length=audio.duration;
      update(entry);
    };
    audio.addEventListener('loadedmetadata',()=>{if(entry.audio!==audio)return;entry.state='ready';follow();});
    for(const name of ['durationchange','timeupdate','seeked'])audio.addEventListener(name,()=>{if(entry.state==='ready')follow();});
    audio.addEventListener('play',()=>{for(const other of entries.values())if(other!==entry&&playing(other))other.audio.pause();follow();});
    for(const name of ['pause','ended'])audio.addEventListener(name,()=>{follow();release();});
    audio.addEventListener('error',()=>{
      if(entry.audio!==audio)return;
      entry.audio=null;URL.revokeObjectURL(url);Object.assign(entry,{url:null,blob:null,state:'failed',message:'This song is damaged and cannot be played.'});update(entry);
    });
    audio.src=url;
  }
  async function load(entry){
    try{
      const response=await fetch(`/api/chats/${encodeURIComponent(entry.chat)}/songs/${entry.id}`,{headers:{'X-Bolt-Token':token},signal:entry.cancel.signal});
      if(response.status===401)unauthorized?.();
      if(!response.ok)throw new Error((await response.json().catch(()=>({}))).error||'The song could not be loaded.');
      const blob=new Blob([await response.arrayBuffer()],{type:'audio/mpeg'});
      if(entries.get(entry.key)===entry)ready(entry,blob);
    }catch(error){Object.assign(entry,{state:'failed',message:error instanceof TypeError?'The song could not be loaded.':error.message});update(entry);}
  }
  function entryFor(id){
    const key=keyOf(id);let entry=entries.get(key);
    if(!entry){entry={key,id,chat:chatId(),state:'loading',time:0,length:0,cancel:new AbortController()};entries.set(key,entry);load(entry);}
    return entry;
  }
  function fill(next){
    for(const node of next.querySelectorAll('.server-song')){
      if(ID.test(node.dataset.song||''))paint(node,entryFor(node.dataset.song));else node.remove();
    }
  }
  root.addEventListener('click',event=>{
    const target=event.target.closest('[data-song-action]'),node=target?.closest('.server-song'),id=node?.dataset.song;
    if(!id||!ID.test(id))return;
    event.preventDefault();const entry=entryFor(id),action=target.dataset.songAction;
    if(action==='retry'){if(entry.state==='failed')drop(entry);update(entryFor(id));return;}
    if(entry.state!=='ready')return;
    if(action==='save')saveBlob(entry.blob,songFile(titleAfter(node),id));
    if(action==='play'){if(playing(entry))entry.audio.pause();else entry.audio.play().catch(error=>{if(error.name!=='AbortError'&&entry.audio)toast('The song could not be played.');});}
  });
  root.addEventListener('input',event=>{
    if(!event.target.matches('.song-seek'))return;
    const entry=entries.get(keyOf(event.target.closest('.server-song')?.dataset.song));
    if(entry?.state!=='ready')return;
    entry.time=entry.audio.currentTime=Number(event.target.value);update(entry);
  });
  return {fill,release,
    // Opening a chat tries songs that failed again.
    retryFailed(){for(const entry of [...entries.values()])if(entry.state==='failed')drop(entry);}};
}
