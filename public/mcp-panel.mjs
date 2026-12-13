// MCP servers: setup and tool choice in Settings, and the per-chat choice below the message box.
const $=s=>document.querySelector(s);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const count=n=>n.toLocaleString();

export function initMcp({api,toast,currentChat,newChat,patchChat,isRunning}){
  let data={servers:[],presets:[]},editing=null,confirmRemove=null,busy=false;
  const feedback=text=>{$('#mcp-feedback').textContent=text;};
  const uses=(server,tool)=>!server.selected||server.selected.includes(tool.name);
  const cost=server=>(server.tools||[]).filter(t=>uses(server,t)).reduce((sum,t)=>sum+t.tokens,0);

  async function refresh(){
    try{data=await api('/mcp');render();}catch(error){feedback(error.message);}
  }
  function renderButton(){
    const on=(currentChat()?.mcpServers||[]).length,button=$('#mcp-button');
    button.hidden=!data.servers.length;
    button.textContent=on?'MCP · '+on:'MCP';button.disabled=isRunning();
  }
  function render(){
    renderButton();
    const open=new Set([...$('#mcp-servers').querySelectorAll('details[open]')].map(d=>d.dataset.server));
    $('#mcp-servers').innerHTML=data.servers.map(server=>{
      const tools=server.tools||[],on=tools.filter(t=>uses(server,t)).length;
      const remove=confirmRemove===server.name?`<button type="button" class="skill-remove danger" data-remove="${esc(server.name)}">Confirm remove</button>`:`<button type="button" class="skill-remove" data-ask-remove="${esc(server.name)}">Remove</button>`;
      return `<div class="mcp-server"><div class="skill-row"><div class="skill-text"><div class="skill-title"><span class="skill-name">${esc(server.label)}</span></div><small title="${esc([server.command,...server.args].join(' '))}">${on} of ${tools.length} tools · about ${count(cost(server))} input tokens</small></div><button type="button" class="skill-remove" data-edit="${esc(server.name)}">${server.preset?'Set up again':'Edit'}</button>${remove}</div>
        <details data-server="${esc(server.name)}" ${open.has(server.name)?'open':''}><summary>Tools</summary>${tools.map(t=>`<label class="mcp-tool" title="${esc(t.description)}"><input type="checkbox" data-tool="${esc(t.name)}" ${uses(server,t)?'checked':''}><span>${esc(t.name)}</span><small>${count(t.tokens)}</small></label>`).join('')}</details></div>`;
    }).join('')||'<p class="inspector-empty">No MCP servers yet.</p>';
    for(const preset of data.presets)$('#add-mcp-'+preset.id).hidden=data.servers.some(s=>s.name===preset.id);
  }

  function openForm(presetId,server){
    const preset=data.presets.find(p=>p.id===presetId);
    editing=presetId||null;feedback('');
    $('#mcp-form').hidden=false;
    $('#mcp-form-help').textContent=preset?`${preset.label} needs ${preset.needs} The first start downloads the server.`:'JoltDesk starts this command and talks to it over standard input and output.';
    $('#mcp-custom-fields').hidden=!!preset;
    $('#mcp-path').hidden=!preset?.needsPath;$('#mcp-path').value=server?.env?.GODOT_PATH||'';
    $('#mcp-name').value=server&&!preset?server.name:'';$('#mcp-name').readOnly=!!server&&!preset;
    $('#mcp-command').value=server&&!preset?server.command:'';
    $('#mcp-args').value=server&&!preset?server.args.join('\n'):'';
    $('#mcp-env').value=server&&!preset?Object.entries(server.env).map(([k,v])=>`${k}=${v}`).join('\n'):'';
    $('#mcp-form').scrollIntoView({block:'nearest'});
  }
  async function saveServer(){
    if(busy)return;
    const lines=id=>$(id).value.split('\n').map(line=>line.trim()).filter(Boolean);
    const env={};
    for(const line of editing?[]:lines('#mcp-env')){
      const at=line.indexOf('=');if(at<1)return feedback('Write environment variables as NAME=value.');
      env[line.slice(0,at).trim()]=line.slice(at+1).trim();
    }
    busy=true;$('#save-mcp').disabled=true;feedback('Starting the server. The first start can take a minute…');
    try{
      const server=await api('/mcp',editing?{preset:editing,path:$('#mcp-path').value}:{name:$('#mcp-name').value,command:$('#mcp-command').value,args:lines('#mcp-args'),env});
      $('#mcp-form').hidden=true;await refresh();
      feedback(`${server.label} works and offers ${server.tools.length} tools. Turn it on in a chat with the MCP button.`);
    }catch(error){feedback(error.message);}
    finally{busy=false;$('#save-mcp').disabled=false;}
  }
  $('#add-mcp-blender').onclick=()=>openForm('blender');
  $('#add-mcp-godot').onclick=()=>openForm('godot');
  $('#add-mcp-custom').onclick=()=>openForm(null);
  $('#cancel-mcp').onclick=()=>{$('#mcp-form').hidden=true;feedback('');};
  $('#save-mcp').onclick=saveServer;
  // Enter in these fields must not submit the API connection form around them.
  $('#mcp-form').addEventListener('keydown',event=>{if(event.key==='Enter'&&event.target.matches('input')){event.preventDefault();saveServer();}});
  $('#mcp-servers').addEventListener('click',async event=>{
    const edit=event.target.closest('[data-edit]'),ask=event.target.closest('[data-ask-remove]'),remove=event.target.closest('[data-remove]');
    if(edit){const server=data.servers.find(s=>s.name===edit.dataset.edit);openForm(server.preset,server);}
    if(ask){confirmRemove=ask.dataset.askRemove;render();}
    if(remove){
      const name=remove.dataset.remove;confirmRemove=null;
      try{
        await api('/mcp/remove',{name});
        const chat=currentChat();if(chat?.mcpServers)chat.mcpServers=chat.mcpServers.filter(n=>n!==name);
      }catch(error){feedback(error.message);}
      await refresh();
    }
  });
  $('#mcp-servers').addEventListener('change',async event=>{
    const list=event.target.closest('[data-server]');if(!list)return;
    const selected=[...list.querySelectorAll('[data-tool]:checked')].map(box=>box.dataset.tool);
    try{await api('/mcp/tools',{name:list.dataset.server,selected});}catch(error){feedback(error.message);}
    await refresh();
  });
  new MutationObserver(()=>{if($('#settings-dialog').open){confirmRemove=null;$('#mcp-form').hidden=true;feedback('');refresh();}})
    .observe($('#settings-dialog'),{attributes:true,attributeFilter:['open']});

  $('#mcp-button').onclick=async()=>{
    await refresh();
    const chat=currentChat(),on=chat?.mcpServers||[];
    $('#mcp-choices').innerHTML=data.servers.map(s=>`<label class="mcp-choice"><input type="checkbox" value="${esc(s.name)}" ${on.includes(s.name)?'checked':''}><span>${esc(s.label)}</span><small>about ${count(cost(s))} input tokens</small></label>`).join('');
    const level=chat?.mode||'chat';
    $('#mcp-note').textContent=(level==='chat'?'This chat is in Chat only mode, so the tools stay off until you choose Ask before changes or Bypass approvals. ':level==='read'?'In Read files mode only tools that look things up can run. ':'')+'Changing this in a long chat makes a local model read the whole conversation again.';
    $('#mcp-dialog').showModal();
  };
  $('#mcp-cancel').onclick=()=>$('#mcp-dialog').close();
  $('#mcp-apply').onclick=async()=>{
    try{
      const mcpServers=[...$('#mcp-choices').querySelectorAll('input:checked')].map(box=>box.value);
      if(!currentChat())await newChat();
      await patchChat({mcpServers});
      $('#mcp-dialog').close();renderButton();
    }catch(error){toast(error.message);}
  };
  refresh();
  return {refresh,renderButton};
}
