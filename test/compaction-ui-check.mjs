// Compacting shows live progress in the chat, can be stopped, and updates the context meter afterwards.
import { _electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { startServer } from '../server.mjs';

const requests=[];let reports=true,fail=false,gate=null;
// Each compaction step waits until the check has seen the one before it.
const step=()=>new Promise(r=>{gate=r;});
const next=async()=>{await expect.poll(()=>!!gate).toBe(true);const go=gate;gate=null;go();};
const api=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const json=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
  if(req.method==='GET')return json(req.url.includes('/models')?{data:[{id:'compact-test',context_length:128000}]}:{default_generation_settings:{n_ctx:128000}});
  const body=JSON.parse(raw),compacting=body.messages.length===2&&/summar/i.test(JSON.stringify(body.messages[0].content));
  requests.push({compacting,body});
  if(compacting&&fail){res.statusCode=400;return json({error:{message:'Summary refused'}});}
  res.writeHead(200,{'Content-Type':'text/event-stream'});
  const send=data=>res.write('data: '+JSON.stringify({id:'c1',object:'chat.completion.chunk',created:1,model:'compact-test',...data})+'\n\n');
  const text=content=>send({choices:[{index:0,delta:{role:'assistant',content}}]});
  if(compacting){
    if(reports){send({choices:[],prompt_progress:{total:30000,cache:1200,processed:12900,time_ms:900}});await step();send({choices:[],prompt_progress:{total:30000,cache:1200,processed:30000,time_ms:2000}});}
    else await step();
    text('## Goal\n'+'Summary text. '.repeat(40));await step();text('End of summary.');
  }else text('Reply done.');
  send({choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:60000,completion_tokens:5,total_tokens:60005}});
  res.end('data: [DONE]\n\n');
});
await new Promise(r=>api.listen(0,'127.0.0.1',r));
const dir=path.resolve('work/compaction-'+Date.now());await fs.mkdir(dir,{recursive:true});
const packaged=process.env.BOLT_TEST_PACKAGED==='1';
const server=await startServer({dataDir:dir,autoStartUpdates:false});
const env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;
const call=async(url,body)=>{const r=await fetch(server.url+'/api'+url,{method:body?'POST':'GET',headers:{'Content-Type':'application/json','X-Bolt-Token':server.token},body:body?JSON.stringify(body):undefined});const data=await r.json();if(!r.ok)throw new Error(data.error);return data;};
let app;
try{
  await call('/connect',{provider:'local',baseUrl:`http://127.0.0.1:${api.address().port}/v1`,profile:'llamacpp',name:'Local',key:'',maxTokens:'auto'});
  // The packaged app reads the saved connection from the same data folder.
  if(packaged)server.close();
  // With BOLT_TEST_PACKAGED=1 the packaged app runs its own server, bundled engine and extension.
  app=await _electron.launch(packaged?{executablePath:path.resolve(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked/JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});
  const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>{errors.push(e.message);console.log('PAGE ERROR',e.message);});
  await expect(page.locator('#app-version')).toHaveText(/^v\d/);
  await page.locator('#add-conversation').click();await expect(page.locator('#status')).toHaveText('Pi-Bolt connected');
  const say=async text=>{await page.locator('#prompt').fill(text);await page.locator('#send').click();await expect(page.locator('#status')).toHaveText('Response complete',{timeout:20000});};
  const big='word '.repeat(24000);
  await say('First '+big);await say('Second '+big);
  await expect(page.locator('#context')).toContainText('Context 60,005 / 128,000');
  const panel=page.locator('#compaction'),text=panel.locator('.compaction-text');

  // Stopping leaves the conversation and the meter alone, without an error.
  await page.locator('#compact').click();
  await expect(text).toHaveText('Reading conversation · 43% (12,900 / 30,000 tokens, 1,200 cached)',{timeout:10000});
  await panel.locator('.compaction-stop').click();
  await expect(panel).toContainText('Compaction stopped. The conversation is unchanged.');
  await expect(page.locator('#context')).toContainText('Context 60,005');
  await expect(page.locator('#toast')).not.toContainText('cancelled');
  gate=null;

  await page.locator('#compact').click();
  await expect(panel.locator('strong')).toHaveText('Compacting context');
  await expect(text).toContainText('43% (12,900 / 30,000 tokens, 1,200 cached)',{timeout:10000});
  await expect(page.locator('#status')).toHaveText('Compacting 43%');
  await page.screenshot({path:'work/compaction-progress.png'});
  assert.equal(requests.findLast(r=>r.compacting).body.return_progress,true);
  // A message typed meanwhile stays in the box.
  const before=requests.length;
  await page.locator('#prompt').fill('Keep me');await page.locator('#send').click();
  await expect(page.locator('#toast')).toContainText('finish compacting');await expect(page.locator('#prompt')).toHaveValue('Keep me');
  assert.equal(requests.length,before);
  // Progress survives switching to another chat and reloading the window.
  await page.locator('#add-conversation').click();await expect(panel).toHaveCount(0);
  await page.locator('.open-chat').filter({hasText:'First'}).click();await expect(text).toContainText('43%');
  await page.reload();await page.locator('.open-chat').filter({hasText:'First'}).click();await expect(text).toContainText('43%',{timeout:10000});
  await next();await expect(text).toContainText(/Writing summary · ~\d+ tokens/);
  await next();await expect(panel.locator('strong')).toHaveText('Context compacted');
  await expect(text).toHaveText(/^60,005 → ~[\d,]+ tokens$/);
  // The meter drops at once instead of repeating the last reply's size.
  const after=(await text.textContent()).match(/~([\d,]+)/)[1];assert.ok(Number(after.replace(/,/g,''))<40000,after);
  await expect(page.locator('#context')).toContainText(`Context ~${after} / 128,000`);
  await page.screenshot({path:'work/compaction-done.png'});
  await page.reload();await page.locator('.open-chat').filter({hasText:'First'}).click();
  await expect(page.locator('#context')).toContainText(`Context ~${after} / 128,000`,{timeout:10000});
  // The next reply brings the exact size back, and sending works again.
  await say('Third '+big);await expect(page.locator('#context')).toContainText('Context 60,005 / 128,000');

  // Servers without prompt progress still show the request size, then the summary length.
  reports=false;await page.locator('#compact').click();
  await expect(text).toHaveText(/^Reading conversation · ~[\d,]+ tokens$/,{timeout:10000});
  await next();await expect(text).toContainText('Writing summary');await next();
  await expect(panel.locator('strong')).toHaveText('Context compacted');
  // A refused summary says so in the chat.
  await say('Fourth '+big);fail=true;await page.locator('#compact').click();
  await expect(panel.locator('strong')).toHaveText('Context not compacted',{timeout:30000});await expect(text).toContainText('Summary refused');
  assert.deepEqual(errors,[]);
  console.log('COMPACTION UI PASS: live progress, stop, blocked send, chat switch and reload, updated context meter, no-progress server and failure.');
}finally{await app?.close();if(!packaged)server.close();api.close();api.closeAllConnections();}
