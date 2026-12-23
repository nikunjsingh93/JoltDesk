import {randomUUID} from 'node:crypto';
// Messages sent while a chat is working. A steer waits inside the engine, which delivers it
// before the next model call. A 'next' message waits here and starts its own turn when the
// agent finishes, so it gets its own undo point. Paused messages wait for the user.
export function createMessageQueue({broadcast,runner,start,prepare}){
  const chats=new Map();
  const state=id=>{if(!chats.has(id))chats.set(id,{items:[],lock:Promise.resolve()});return chats.get(id);};
  const view=id=>(chats.get(id)?.items||[]).map(item=>({id:item.id,kind:item.kind,text:item.text,files:item.files.map(f=>f.name),paused:item.paused}));
  const changed=id=>broadcast(id,{type:'queue',items:view(id)});
  // One change at a time per chat, so a message cannot be lost or sent twice.
  const locked=(id,work)=>{const s=state(id),run=s.lock.then(work);s.lock=run.catch(()=>{});return run;};
  const inEngine=item=>item.kind==='steer'&&!item.paused;
  const drop=(s,item)=>{const i=s.items.indexOf(item);if(i>=0)s.items.splice(i,1);return i>=0;};
  const asPrompt=item=>({message:item.text,files:item.files});
  async function steer(chat,rpc,item){
    const s=state(chat.id);
    // Prepared again when a paused message is sent: the model or permission may have changed.
    item.payload=await prepare(chat,rpc,asPrompt(item));
    Object.assign(item,{kind:'steer',paused:false});s.items.push(item);changed(chat.id);
    try{const result=await rpc.command('steer',item.payload);if(result?.disposition==='handled'&&drop(s,item))changed(chat.id);}
    catch(error){drop(s,item);changed(chat.id);throw error;}
  }
  // Takes back the steers the engine has not used yet. It may already be using the first one.
  async function takeBack(id,rpc){
    const waiting=state(id).items.filter(inEngine);if(!waiting.length)return [];
    const left=(await rpc.command('clear_queue')).steering.length;
    return left?waiting.slice(-left):[];
  }
  return {
    view,
    prompt:(chat,msg)=>locked(chat.id,()=>start(chat,msg,false)),
    add:(chat,kind,msg)=>locked(chat.id,async()=>{
      const rpc=runner(chat.id),item={id:randomUUID(),kind,text:String(msg.message||''),files:msg.files||[],paused:false};
      // The agent finished while this message was on its way.
      if(!rpc?.busy)return start(chat,asPrompt(item),true);
      if(kind==='steer')return steer(chat,rpc,item);
      state(chat.id).items.push(item);changed(chat.id);
    }),
    // The engine added a waiting steer to the conversation.
    delivered(id){const s=chats.get(id),item=s?.items.find(inEngine);if(item){drop(s,item);changed(id);}},
    remove:(chat,itemId)=>locked(chat.id,async()=>{
      const s=state(chat.id),rpc=runner(chat.id),item=s.items.find(i=>i.id===itemId);
      if(!item)throw new Error('The agent already has this message.');
      if(inEngine(item)){
        const back=await takeBack(chat.id,rpc);
        for(const other of back)if(other!==item)await rpc.command('steer',other.payload);
        if(!back.includes(item))throw new Error('The agent already has this message.');
      }
      drop(s,item);changed(chat.id);return item;
    }),
    send:(chat,itemId)=>locked(chat.id,async()=>{
      const s=state(chat.id),rpc=runner(chat.id),item=s.items.find(i=>i.id===itemId);
      if(!item||inEngine(item))return;
      const index=s.items.indexOf(item);drop(s,item);
      try{if(rpc?.busy)await steer(chat,rpc,item);else{changed(chat.id);await start(chat,asPrompt(item),true);}}
      catch(error){item.kind='next';item.paused=true;s.items.splice(index,0,item);changed(chat.id);throw error;}
    }),
    // Stop keeps waiting messages on screen but does not send them.
    stop:(chat,rpc)=>locked(chat.id,async()=>{
      const s=state(chat.id);for(const item of await takeBack(chat.id,rpc))item.kind='next';
      const waiting=s.items.filter(item=>!inEngine(item));
      if(waiting.length){for(const item of waiting)item.paused=true;changed(chat.id);}
    }),
    // After a normal finish the next waiting message starts. After a stop or an error they wait.
    settled:(chat,ok)=>{
      if(!chats.get(chat.id)?.items.length)return Promise.resolve();
      return locked(chat.id,async()=>{
        const s=state(chat.id),rpc=runner(chat.id);if(rpc?.busy)return;
        if(s.items.some(inEngine))await rpc?.command('clear_queue').catch(()=>{});
        for(const item of s.items){if(inEngine(item))item.kind='next';if(!ok)item.paused=true;}
        const item=s.items.find(i=>!i.paused);if(item)drop(s,item);
        changed(chat.id);if(!item)return;
        try{await start(chat,asPrompt(item),true);}
        catch(error){item.paused=true;s.items.unshift(item);changed(chat.id);broadcast(chat.id,{type:'app_error',message:error.message});}
      });
    },
    closed(id){const s=chats.get(id);if(!s?.items.length)return;for(const item of s.items){item.kind='next';item.paused=true;}changed(id);},
    forget:id=>chats.delete(id),
  };
}
