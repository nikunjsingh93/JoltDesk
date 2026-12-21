// Hosted mode in the browser: the server's project files (choose a folder, upload,
// download, preview), logging out, and reconnecting after the connection drops.
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const isPage=name=>/\.html?$/i.test(name);
const size=bytes=>bytes<1024?bytes+' B':bytes<1048576?(bytes/1024).toFixed(1)+' KB':bytes<1073741824?(bytes/1048576).toFixed(1)+' MB':(bytes/1073741824).toFixed(2)+' GB';

export function initHosted({api,toast,getConfig,setConfig,currentChat,reopen,confirmAction,renderSidebar}){
  const {linkKey}=getConfig().hosted;
  document.body.classList.add('hosted');
  const link=(kind,path,extra={})=>`/hosted/${kind}?${new URLSearchParams({key:linkKey,path,...extra})}`;

  // Sidebar buttons.
  const bottom=$('.sidebar-bottom'),filesButton=document.createElement('button'),logout=document.createElement('button');
  filesButton.id='server-files';filesButton.className='settings-button';filesButton.innerHTML='▱ <span>Server files</span>';
  logout.id='logout';logout.className='settings-button';logout.innerHTML='⏻ <span>Log out</span>';
  const install=document.createElement('button');
  install.id='install-app';install.className='settings-button';install.innerHTML='⤓ <span>Install app</span>';
  install.onclick=()=>window.joltInstall?.prompt().catch(()=>{});
  const offerInstall=()=>{install.hidden=!window.joltInstall;};offerInstall();window.addEventListener('jolt-install',offerInstall);
  bottom.append(filesButton,install,logout);
  logout.onclick=async()=>{try{await fetch('/auth/logout',{method:'POST'});}finally{location.replace('/login');}};

  // Server files dialog. It is also the folder picker for new projects.
  const dialog=document.createElement('dialog');dialog.id='server-files-dialog';dialog.setAttribute('aria-labelledby','server-files-title');
  dialog.innerHTML=`<div class="dialog-top"><h2 id="server-files-title">Server files</h2><button type="button" class="icon" id="server-files-close" aria-label="Close">✕</button></div>
    <nav id="server-path" aria-label="Folder path"></nav>
    <div class="server-actions"><button type="button" id="server-new-folder">＋ Folder</button><button type="button" id="server-upload">Upload files</button><button type="button" id="server-upload-folder">Upload folder</button><button type="button" id="server-upload-zip">Upload zip</button><a id="server-zip" download>Download zip</a></div>
    <label class="checkbox" id="server-modules-label"><input type="checkbox" id="server-modules"> Include node_modules in the zip</label>
    <form id="server-folder-form" hidden><input id="server-folder-name" maxlength="120" placeholder="Folder name" aria-label="Folder name" spellcheck="false"><button type="submit">Create</button></form>
    <p id="server-status" role="status"></p><div id="server-list"></div>
    <div class="delete-actions"><button type="button" id="server-choose" class="primary-inline">Use this folder</button></div>
    <input type="file" id="server-file-input" multiple hidden><input type="file" id="server-folder-input" webkitdirectory hidden><input type="file" id="server-zip-input" accept=".zip,application/zip" hidden>`;
  document.body.append(dialog);
  let here='',absolute='',choose=null,busy=false;
  const status=text=>{$('#server-status').textContent=text;};
  async function show(path,chat){
    try{
      const result=await api(`/hosted/files?${new URLSearchParams({path,...(chat?{chat}:{})})}`);
      here=result.path;absolute=result.absolute;
      const parts=here?here.split('/'):[];
      $('#server-path').innerHTML=[`<button type="button" data-path="">projects</button>`,...parts.map((part,i)=>`<button type="button" data-path="${esc(parts.slice(0,i+1).join('/'))}">${esc(part)}</button>`)].join('<span>/</span>');
      $('#server-list').innerHTML=result.entries.map(entry=>{
        const full=(here?here+'/':'')+entry.name;
        return entry.folder?`<div class="server-entry"><button type="button" data-path="${esc(full)}">▱ ${esc(entry.name)}</button></div>`
          :`<div class="server-entry"><span class="server-name">${esc(entry.name)}</span><small>${size(entry.size)}</small>${here&&isPage(entry.name)?`<a href="${esc(link('preview',full))}" target="_blank" rel="noopener">Preview</a>`:''}<a href="${esc(link('download',full))}" download>Download</a></div>`;
      }).join('')||'<p class="inspector-empty">This folder is empty.</p>';
      if(result.total>result.entries.length)$('#server-list').insertAdjacentHTML('beforeend',`<p class="inspector-empty">${result.total-result.entries.length} more entries are not shown.</p>`);
      paintZip();$('#server-choose').disabled=!here;
    }catch(error){status(error.message);}
  }
  function paintZip(){
    const button=$('#server-zip');button.hidden=$('#server-modules-label').hidden=!here;
    button.href=link('download',here,$('#server-modules').checked?{modules:'1'}:{});
  }
  function openFiles({path='',chat,picker=null}={}){
    choose=picker;status('');$('#server-folder-form').hidden=true;$('#server-choose').hidden=!picker;
    $('#server-files-title').textContent=picker?'Choose a project folder':'Server files';
    document.body.classList.remove('sidebar-open');
    if(!dialog.open)dialog.showModal();
    return show(path,chat);
  }
  function put(url,file,label){
    return new Promise((resolve,reject)=>{
      const request=new XMLHttpRequest();request.open('PUT','/api'+url);
      request.setRequestHeader('X-Bolt-Token',window.BOLT_TOKEN);request.setRequestHeader('Content-Type','application/octet-stream');
      request.upload.onprogress=e=>{if(e.lengthComputable)status(`${label} · ${Math.round(100*e.loaded/e.total)}%`);};
      request.onload=()=>{let body={};try{body=JSON.parse(request.responseText);}catch{}
        request.status<300?resolve(body):reject(Object.assign(new Error(body.error||`Upload failed (${request.status}).`),{status:request.status}));};
      request.onerror=()=>reject(new Error('The upload was interrupted.'));
      request.send(file);
    });
  }
  async function upload(files){
    if(busy||!files.length)return;
    busy=true;const target=here;let done=0,skipped=0,replace=null;
    try{
      for(const file of files){
        const name=file.webkitRelativePath||file.name,path=(target?target+'/':'')+name,label=`Uploading ${done+skipped+1} of ${files.length}: ${name}`;
        status(label);
        const send=again=>put(`/hosted/upload?${new URLSearchParams({path,...(again?{replace:'1'}:{})})}`,file,label);
        try{await send(replace===true);done++;}
        catch(error){
          if(error.status!==409)throw error;
          if(replace===null)replace=await confirmAction({title:'Replace existing files?',message:`${name} is already in this folder. Replace it, and any others that exist?`,confirm:'Replace',cancel:'Keep existing files'});
          if(replace){await send(true);done++;}else skipped++;
        }
      }
      status(`Uploaded ${done} file${done===1?'':'s'}.${skipped?` Kept ${skipped} existing.`:''}`);
    }catch(error){status(`${error.message} ${done} of ${files.length} uploaded.`);}
    finally{busy=false;await show(target);}
  }
  dialog.addEventListener('click',event=>{const target=event.target.closest('button[data-path]');if(target){status('');show(target.dataset.path);}});
  $('#server-files-close').onclick=()=>dialog.close();
  $('#server-modules').onchange=paintZip;
  $('#server-new-folder').onclick=()=>{$('#server-folder-form').hidden=false;$('#server-folder-name').value='';$('#server-folder-name').focus();};
  $('#server-folder-form').onsubmit=async event=>{event.preventDefault();try{const made=await api('/hosted/folder',{path:here,name:$('#server-folder-name').value});$('#server-folder-form').hidden=true;status('');await show(made.path);}catch(error){status(error.message);}};
  for(const [button,input] of [['#server-upload','#server-file-input'],['#server-upload-folder','#server-folder-input'],['#server-upload-zip','#server-zip-input']])$(button).onclick=()=>$(input).click();
  for(const input of ['#server-file-input','#server-folder-input'])$(input).onchange=async event=>{const files=[...event.target.files];event.target.value='';await upload(files);};
  $('#server-zip-input').onchange=async event=>{
    const [file]=event.target.files;event.target.value='';if(!file||busy)return;
    busy=true;
    try{const made=await put(`/hosted/unzip?${new URLSearchParams({path:here,name:file.name})}`,file,'Uploading '+file.name);status('Unpacked '+file.name+'.');await show(made.path);}
    catch(error){status(error.message);}finally{busy=false;}
  };
  $('#server-choose').onclick=()=>{dialog.close();choose?.(absolute);};
  filesButton.onclick=()=>openFiles();

  // New project: pick or create a folder on the server.
  $('#browse').classList.remove('hidden');
  $('#browse').onclick=()=>openFiles({picker:path=>{$('#project-path').value=path;if(!$('#project-name').value)$('#project-name').value=path.split(/[\\/]/).at(-1);}});
  // Files tab: open the chat's own folder.
  const folder=document.createElement('button');folder.type='button';folder.id='open-chat-folder';folder.className='instruction-create';folder.textContent='▱ Open this chat’s folder';
  folder.onclick=()=>{const chat=currentChat();if(chat)openFiles({path:'.',chat:chat.id});else openFiles();};
  $('#inspector-files').before(folder);

  // Reconnect. Work continues on the server, so reopening the chat shows its live state.
  let timer=0,delay=1000,checking=false,hiddenAt=0;
  async function check(force=false){
    clearTimeout(timer);if(checking)return;checking=true;
    try{
      const response=await fetch('/auth/session',{signal:AbortSignal.timeout(8000)});
      if(response.status===401){location.replace('/login');return;}
      if(!response.ok)throw new Error('unavailable');
      setConfig(await api('/config'));renderSidebar();
      await reopen(force===true);delay=1000;
    }catch{$('#status').textContent='Reconnecting…';timer=setTimeout(check,delay,force);delay=Math.min(delay*2,15000);}
    finally{checking=false;}
  }
  const later=()=>{clearTimeout(timer);$('#status').textContent='Reconnecting…';timer=setTimeout(check,delay);delay=Math.min(delay*2,15000);};
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden){hiddenAt=Date.now();return;}
    // A phone can drop the connection while the app is in the background without telling it.
    check(Date.now()-hiddenAt>30000);
  });
  window.addEventListener('online',check);window.addEventListener('pageshow',event=>{if(event.persisted)check();});

  return {
    disconnected:later,
    // Links beside a finished file in the Files tab.
    fileLinks(chatId,path){
      return `<span class="file-links">${isPage(path)?`<a href="${esc(link('preview',path,{chat:chatId}))}" target="_blank" rel="noopener">Preview</a>`:''}<a href="${esc(link('download',path,{chat:chatId}))}" download>Download</a></span>`;
    },
    // Opens the chat that is working, or the one opened last on this device.
    startChat(){
      const {chats,runningChats}=getConfig();let last='';try{last=localStorage.getItem('joltdesk-last-chat');}catch{}
      return chats.find(c=>runningChats.includes(c.id))||chats.find(c=>c.id===last)||null;
    },
    opened(chat){try{localStorage.setItem('joltdesk-last-chat',chat.id);}catch{}}
  };
}
// iOS lays the keyboard over the page instead of resizing it, which would hide the message box.
const viewport=window.visualViewport;
if(viewport){
  const fit=()=>{
    const open=Math.abs(viewport.scale-1)<0.05&&innerHeight-viewport.height>80;
    document.body.style.setProperty('--visible-height',viewport.height+'px');
    document.body.classList.toggle('keyboard-open',open);
    if(window.scrollY)window.scrollTo(0,0);
  };
  viewport.addEventListener('resize',fit);fit();
}
