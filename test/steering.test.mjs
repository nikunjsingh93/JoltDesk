import {test} from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {WebSocket} from 'ws';
import {startServer} from '../server.mjs';
// Loads the model server from that file without running its test again.
process.env.BOLT_FIXTURE_ONLY='1';
const {concurrentFixture}=await import('./concurrent-chats.test.mjs');

test('messages sent while the agent works join at the next step or wait their turn',async()=>{
  const fixture=await concurrentFixture(),server=await startServer({dataDir:path.resolve('work/steering-'+Date.now()),autoStartUpdates:false});
  const api=async(route,body,method=body?'POST':'GET')=>{const r=await fetch(server.url+'/api'+route,{method,headers:{'Content-Type':'application/json','X-Bolt-Token':server.token},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  const sockets=[];
  const open=async slot=>{
    await api('/connect',{provider:'local',baseUrl:`${fixture.url}/${slot.toLowerCase()}/v1`,key:'key-'+slot,name:slot,maxTokens:''});
    const chat=await api('/chats',{});await api('/chats/'+chat.id,{mode:'bypass'},'PATCH');
    const events=[],ws=new WebSocket(server.url.replace('http','ws')+`/stream?chat=${chat.id}&token=${server.token}`);sockets.push(ws);
    ws.on('message',data=>events.push(JSON.parse(data)));await new Promise(r=>ws.once('open',r));
    const until=async(check,label)=>{for(const end=Date.now()+20000;Date.now()<end;){const found=check();if(found)return found;await new Promise(r=>setTimeout(r,10));}throw new Error('Timeout: '+label+' '+JSON.stringify(events.slice(-4)).slice(0,900));};
    return {chat,events,until,send:data=>ws.send(JSON.stringify(data)),
      waiting:()=>events.findLast(e=>e.type==='queue')?.items||[],
      settled:n=>until(()=>events.filter(e=>e.type==='agent_settled').length>=n,'settled '+n),
      users:async()=>(await api('/chats/'+chat.id+'/history')).messages.filter(m=>m.role==='user').map(m=>typeof m.content==='string'?m.content:m.content.map(c=>c.text).join(''))};
  };
  try{
    // The first reply ends in a tool call, so a steer arrives before the next model call.
    const a=await open('MAC');
    a.send({type:'prompt',message:'Write the file'});await a.until(()=>a.events.some(e=>e.type==='message_update'),'reply');
    a.send({type:'next',message:'Then summarise'});a.send({type:'steer',message:'Drop this one'});a.send({type:'steer',message:'Use blue'});
    await a.until(()=>a.waiting().length===3,'three waiting');
    a.send({type:'queue_remove',id:a.waiting()[1].id});await a.until(()=>a.waiting().length===2,'one removed');
    assert.deepEqual((await api('/chats/'+a.chat.id+'/history')).waiting.map(i=>[i.kind,i.text,i.paused]),[['next','Then summarise',false],['steer','Use blue',false]]);
    await a.settled(2);
    assert.deepEqual(await a.users(),['Write the file','Use blue','Then summarise']);assert.equal(a.waiting().length,0);
    const calls=fixture.requests.filter(r=>r.slot==='MAC').map(r=>r.body.messages.map(m=>m.role+(m.role==='user'?':'+JSON.stringify(m.content):'')));
    assert.equal(calls.length,3);assert.ok(calls[1].at(-1).includes('Use blue'));assert.equal(calls[1].at(-2),'tool');assert.ok(!JSON.stringify(calls).includes('Drop this one'));assert.ok(!JSON.stringify(calls[1]).includes('summarise'));
    assert.deepEqual(a.events.filter(e=>e.fromQueue).map(e=>e.message.content[0].text),['Use blue','Then summarise']);
    assert.equal((await api('/chats/'+a.chat.id+'/checkpoints')).turns.length<=2,true);

    // A message that arrives just after the agent finished starts a turn instead of getting stuck.
    a.send({type:'steer',message:'Too late'});await a.settled(3);assert.equal((await a.users()).at(-1),'Too late');

    // Stop keeps waiting messages but does not send them.
    const b=await open('STUDIO');
    b.send({type:'prompt',message:'Explain'});await b.until(()=>b.events.some(e=>e.type==='message_update'),'reply');
    // Messages sent in one burst keep their order.
    const burst=Array.from({length:25},(_,i)=>'Burst '+i);for(const message of burst)b.send({type:'next',message});
    await b.until(()=>b.waiting().length===25,'burst');assert.deepEqual(b.waiting().map(i=>i.text),burst);
    for(const item of b.waiting())b.send({type:'queue_remove',id:item.id});await b.until(()=>b.waiting().length===0,'burst removed');
    b.send({type:'steer',message:'First',files:[{name:'note.txt',type:'text/plain',data:Buffer.from('hello').toString('base64')}]});b.send({type:'next',message:'Second'});
    await b.until(()=>b.waiting().length===2,'two waiting');b.send({type:'abort'});await b.settled(1);await new Promise(r=>setTimeout(r,300));
    assert.deepEqual(b.waiting().map(i=>[i.text,i.paused]),[['First',true],['Second',true]]);assert.deepEqual(await b.users(),['Explain']);
    // Edit returns the text and its file. Send now starts the other one.
    b.send({type:'queue_remove',id:b.waiting()[0].id,edit:true});const back=await b.until(()=>b.events.find(e=>e.type==='queue_returned'),'returned');
    assert.equal(back.text,'First');assert.equal(back.files[0].name,'note.txt');
    b.send({type:'queue_send',id:b.waiting()[0].id});await b.settled(2);assert.deepEqual(await b.users(),['Explain','Second']);assert.equal(b.waiting().length,0);
    // A message that cannot be sent comes back.
    b.events.length=0;b.send({type:'prompt',message:'Again'});await b.until(()=>b.events.some(e=>e.type==='message_update'),'reply');
    b.send({type:'steer',message:'Look',files:[{name:'a.exe',type:'',data:'AA=='}]});assert.equal((await b.until(()=>b.events.find(e=>e.type==='queue_returned'),'refused')).text,'Look');
    await b.settled(1);assert.ok(!b.events.some(e=>e.type==='app_error'));
  }finally{for(const ws of sockets)ws.close();server.close();fixture.close();}
});
