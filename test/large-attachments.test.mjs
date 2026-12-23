import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {WebSocket} from 'ws';
import {startServer} from '../server.mjs';
import {attachmentBudget,estimateTokens,filesToLeaveOut,largeFileNote,largeFilesNotice} from '../attachments.mjs';

const lines=(count,width=70)=>Array.from({length:count},(_,i)=>`line ${i} `.padEnd(width,'x')).join('\n')+'\n';
const preview=note=>note.split('Preview of the start only:\n')[1];

test('the budget follows the context window and how full the chat is',()=>{
  assert.equal(estimateTokens('x'.repeat(8)),3);
  assert.equal(attachmentBudget(94208),47104);
  assert.equal(attachmentBudget(94208,20000),37104);
  assert.equal(attachmentBudget(94208,74208),10000);
  // A full chat still takes small files, and an unknown window has a fixed limit.
  assert.equal(attachmentBudget(94208,94208),2000);
  assert.equal(attachmentBudget(3000,3000),1500);
  // Without file tools the limit is higher and does not depend on the chat.
  assert.equal(attachmentBudget(94208,90000,false),70656);
  for(const unknown of [null,undefined,0])for(const canRead of [true,false])assert.equal(attachmentBudget(unknown,0,canRead),8000);
});
test('the largest files are left out until the rest fit',()=>{
  const tokens=count=>'x'.repeat(count*3.5);
  assert.deepEqual([...filesToLeaveOut([tokens(8000)],8000)],[]);
  assert.deepEqual([...filesToLeaveOut([tokens(8002)],8000)],[0]);
  assert.deepEqual([...filesToLeaveOut([tokens(100),tokens(300000)],8000)],[1]);
  assert.deepEqual([...filesToLeaveOut([tokens(3000),tokens(5000),tokens(4000),tokens(2000)],8000)],[1,2]);
  // A note would be as long as these files.
  assert.deepEqual([...filesToLeaveOut(Array(30).fill(tokens(400)),8000)],[]);
});
test('the note describes the file and keeps its preview short',()=>{
  const text=lines(5000),note=largeFileNote(text,Buffer.byteLength(text));
  assert.match(note,/355 KB, 5,000 lines, about 101,429 tokens/);assert.match(note,/grep first/);assert.match(note,/Never read the whole file/);
  assert.doesNotMatch(note,/very long/);assert.equal(preview(note),text.slice(0,600));
  assert.equal(preview(largeFileNote('a\n'.repeat(90000),180000)).split('\n').length,20);
  // Minified: one huge line, cut without splitting an emoji.
  const minified='x'.repeat(599)+'😀'.repeat(500000),long=largeFileNote(minified,2e6+599);
  assert.match(long,/2\.00 MB, 1 line, /);assert.match(long,/very long \(up to 1,000,599 characters\)/);
  assert.equal(preview(long),'x'.repeat(599));assert.ok(long.length<1500);
  assert.equal(largeFilesNotice(['a.html']),'a.html is large, so the model will read it in parts.');
  assert.equal(largeFilesNotice(['a','b','c']),'a, b and c are large, so the model will read them in parts.');
});

// A made-up model API. Under /known it reports a 40,000-token context, under /unknown none.
async function fixture(){
  const requests=[];let hold=0,used=0;
  const http=createServer(async(req,res)=>{
    const known=req.url.startsWith('/known/');
    if(req.method==='GET'){
      if(!req.url.includes('/models')){res.writeHead(404);res.end('{}');return;}
      res.setHeader('Content-Type','application/json');res.end(JSON.stringify({data:[{id:'made-up',capabilities:['vision'],...(known?{context_length:40000}:{})}]}));return;
    }
    let raw='';for await(const chunk of req)raw+=chunk;requests.push(JSON.parse(raw));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'c',object:'chat.completion.chunk',model:'made-up',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    send({role:'assistant',content:'Hello'});await new Promise(r=>setTimeout(r,hold));send({},'stop');if(used)res.write('data: '+JSON.stringify({id:'c',object:'chat.completion.chunk',model:'made-up',choices:[],usage:{prompt_tokens:used,completion_tokens:1,total_tokens:used+1}})+'\n\n');res.end('data: [DONE]\n\n');
  });
  await new Promise(r=>http.listen(0,'127.0.0.1',r));
  return {url:'http://127.0.0.1:'+http.address().port,requests,hold:ms=>{hold=ms;},use:tokens=>{used=tokens;},close:()=>http.close()};
}
test('large attached files reach the model as notes in every way a message is sent',async()=>{
  const api=await fixture(),dir=path.resolve('work/large-attachments-'+Date.now()),server=await startServer({dataDir:dir,autoStartUpdates:false}),sockets=[];
  const call=async(route,body,method=body?'POST':'GET')=>{const r=await fetch(server.url+'/api'+route,{method,headers:{'Content-Type':'application/json','X-Bolt-Token':server.token},body:body?JSON.stringify(body):undefined});const data=await r.json();assert.equal(r.status,200,JSON.stringify(data));return data;};
  const file=(name,text,type='text/plain')=>({name,type,data:Buffer.from(text).toString('base64')});
  const open=async(base,mode)=>{
    const config=await call('/connect',{provider:'local',name:base,baseUrl:`${api.url}/${base}/v1`,profile:'generic'});
    const chat=await call('/chats',{});await call('/chats/'+chat.id,{mode},'PATCH');
    const events=[],ws=new WebSocket(server.url.replace('http','ws')+`/stream?chat=${chat.id}&token=${server.token}`);sockets.push(ws);
    ws.on('message',data=>events.push(JSON.parse(data)));await new Promise(r=>ws.once('open',r));
    const until=async(check,label)=>{for(const end=Date.now()+20000;Date.now()<end;){const found=check();if(found)return found;await new Promise(r=>setTimeout(r,10));}throw new Error('Timeout: '+label+' '+JSON.stringify(events.slice(-4)).slice(0,900));};
    const users=async()=>(await call('/chats/'+chat.id+'/history')).messages.filter(m=>m.role==='user').map(m=>typeof m.content==='string'?m.content:m.content.filter(c=>c.type==='text').map(c=>c.text).join(''));
    return {chat,config,events,until,users,send:data=>ws.send(JSON.stringify(data)),notices:()=>events.filter(e=>e.type==='notice').map(e=>e.message),settled:n=>until(()=>events.filter(e=>e.type==='agent_settled').length>=n,'settled '+n)};
  };
  const saved=async chat=>(await fs.readdir(path.join(dir,'workspace','attachments',chat.id)).catch(()=>[])).length;
  const pathIn=(text,name)=>text.match(new RegExp(`<attached_file name="${name}" path="([^"]+)">`))[1];
  try{
    const a=await open('known','read');
    assert.equal(a.config.models[0].contextWindow,40000);assert.ok(!a.config.models[0].contextWindowEstimated);
    // Small: exactly the text that was sent before large files were handled.
    a.send({type:'prompt',message:'Small',files:[file('small.txt','one\ntwo')]});await a.settled(1);
    const small=(await a.users())[0],at=pathIn(small,'small.txt');
    assert.equal(small,`Small\n\n<attached_file name="small.txt" path="${at}">\none\ntwo\n</attached_file>\n\nThis attachment is a saved copy at ${at}. Use this exact absolute path for all file and browser tools; do not use a similarly named file in the working folder. Use browser_open to inspect it and edit for targeted changes when requested.`);
    assert.deepEqual(a.notices(),[]);

    // Huge, next to an image and a small file.
    const huge=lines(15000),pixel='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
    a.send({type:'prompt',message:'Huge',files:[file('camper_van.html',huge,'text/html'),{name:'dot.png',type:'image/png',data:pixel},file('small.txt','one\ntwo')]});await a.settled(2);
    const mixed=(await a.users())[1],target=pathIn(mixed,'camper_van.html');
    assert.ok(mixed.length<4000);assert.match(mixed,/1\.06 MB, 15,000 lines, about 304,286 tokens/);assert.ok(mixed.includes('">\none\ntwo\n</attached_file>'));
    assert.ok(mixed.includes(`a saved copy at ${target}. Use this exact absolute path`));assert.equal(await fs.readFile(target,'utf8'),huge);
    assert.deepEqual(a.notices(),['camper_van.html is large, so the model will read it in parts.']);
    assert.ok(JSON.stringify(api.requests.at(-1).messages.at(-1)).includes(pixel));

    // Several medium files: only the largest ones are left out.
    a.send({type:'prompt',message:'Medium',files:[file('a.txt',lines(350)),file('b.txt',lines(550)),file('c.txt',lines(450))]});await a.settled(3);
    const medium=(await a.users())[2];
    assert.ok(medium.includes(lines(350))&&medium.includes(lines(450)));assert.ok(!medium.includes('line 549'));
    assert.equal(a.notices().at(-1),'b.txt is large, so the model will read it in parts.');

    // While a reply runs: one message joins it and one waits for its own turn.
    api.hold(1500);a.send({type:'prompt',message:'Slow'});await a.until(()=>a.events.filter(e=>e.type==='message_update').length>3,'reply');
    a.send({type:'steer',message:'Steer',files:[file('steer.log',huge)]});a.send({type:'next',message:'Next',files:[file('next.log',huge)]});
    await a.until(()=>a.notices().some(text=>text.startsWith('next.log')),'next');api.hold(0);await a.settled(5);
    const queued=(await a.users()).filter(text=>/^(Steer|Next)/.test(text));
    assert.equal(queued.length,2);for(const text of queued){assert.ok(text.length<3000);assert.match(text,/content was left out/);}

    // No tools to read files: an error, nothing sent or saved, and a queued message comes back.
    const b=await open('known','chat'),before=api.requests.length;
    b.send({type:'prompt',message:'Huge',files:[file('camper_van.html',huge,'text/html')]});
    const error=(await b.until(()=>b.events.find(e=>e.type==='app_error'),'error')).message;
    assert.match(error,/camper_van\.html \(about 304,286 tokens\)/);assert.match(error,/40,000 tokens, and attached text can use up to 30,000/);assert.match(error,/Read files/);
    assert.equal(api.requests.length,before);assert.equal(await saved(b.chat),0);assert.deepEqual(b.notices(),[]);
    // Over half of the window still goes in full, because it cannot be read in parts.
    b.send({type:'prompt',message:'Medium',files:[file('medium.txt',lines(1200))]});await b.settled(1);assert.ok((await b.users())[0].includes(lines(1200)));
    api.hold(1500);b.send({type:'prompt',message:'Slow'});await b.until(()=>api.requests.length===before+2,'slow request');
    b.send({type:'steer',message:'Look',files:[file('steer.log',huge)]});
    const back=await b.until(()=>b.events.find(e=>e.type==='queue_returned'),'returned');assert.equal(back.files[0].name,'steer.log');assert.match(back.message,/Too large to send: steer\.log/);
    api.hold(0);await b.settled(2);

    // A long chat leaves less room: a file this size fits in a new one.
    const d=await open('known','read');api.use(33000);d.send({type:'prompt',message:'Fill'});await d.settled(1);
    d.send({type:'prompt',message:'More',files:[file('a.txt',lines(200)),file('small.txt','one\ntwo')]});await d.settled(2);api.use(0);
    assert.deepEqual(d.notices(),['a.txt is large, so the model will read it in parts.']);assert.ok((await d.users())[1].includes('one\ntwo'));

    // The API reports no context window: a fixed limit of 8,000 tokens.
    const c=await open('unknown','ask');assert.equal(c.config.models[0].contextWindowEstimated,true);
    c.send({type:'prompt',message:'Two',files:[file('fits.txt',lines(350)),file('large.txt',lines(500))]});await c.settled(1);
    const unknown=(await c.users())[0];assert.ok(unknown.includes(lines(350)));assert.ok(!unknown.includes('line 499'));assert.deepEqual(c.notices(),['large.txt is large, so the model will read it in parts.']);
  }finally{for(const ws of sockets)ws.close();server.close();api.close();}
});
