// A reply that ends while the model is thinking says so and can be continued with one click.
import { _electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import path from 'node:path';
import { startServer } from '../server.mjs';

const replies=[{reasoning_content:'Planning the van. _v.set(1.02, 1.93, -0'},{content:'Carrying on.'},{}],requests=[];
const api=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(req.method==='GET'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify(req.url.includes('/models')?{data:[{id:'qwen-local',context_length:40960}]}:{chat_template:'enable_thinking',default_generation_settings:{n_ctx:40960}}));}
  requests.push(JSON.parse(raw));res.writeHead(200,{'Content-Type':'text/event-stream'});
  for(const e of [{choices:[{index:0,delta:{role:'assistant',...replies.shift()},finish_reason:null}]},{choices:[{index:0,delta:{},finish_reason:'stop'}],usage:{prompt_tokens:700,completion_tokens:50,total_tokens:750}}])res.write('data: '+JSON.stringify({id:'c',object:'chat.completion.chunk',model:'qwen-local',...e})+'\n\n');
  res.end('data: [DONE]\n\n');
});
await new Promise(r=>api.listen(0,'127.0.0.1',r));
const dir=path.resolve('work/no-answer-'+Date.now()),server=await startServer({dataDir:dir,autoStartUpdates:false});
const env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;
const packaged=process.env.BOLT_TEST_PACKAGED==='1';
let app;
try{
  const r=await fetch(server.url+'/api/connect',{method:'POST',headers:{'Content-Type':'application/json','X-Bolt-Token':server.token},body:JSON.stringify({provider:'local',baseUrl:`http://127.0.0.1:${api.address().port}/v1`,profile:'llamacpp',name:'Local',key:'',maxTokens:'auto'})});assert.ok(r.ok);
  // The packaged app runs its own server and reads the saved connection from the same data folder.
  if(packaged)server.close();
  app=await _electron.launch(packaged?{executablePath:path.resolve(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked/JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});
  const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await expect(page.locator('#app-version')).toHaveText(/^v\d/);
  await page.locator('#prompt').fill('Build the game');await page.locator('#send').click();
  const notice=page.locator('.no-answer-notice');
  await expect(notice).toContainText('The model stopped while thinking. No answer was produced.',{timeout:20000});
  await expect(page.locator('#status')).toHaveText('Stopped without an answer');
  // The notice is still there after reopening the chat.
  await page.reload();await page.locator('.open-chat').first().click();
  await expect(notice.locator('button')).toBeVisible({timeout:10000});
  await page.locator('#prompt').fill('My unsent draft');
  await page.screenshot({path:'work/no-answer.png'});
  await notice.locator('button').click();
  await expect(page.locator('#messages')).toContainText('Carrying on.',{timeout:20000});
  await expect(page.locator('#status')).toHaveText('Response complete');
  await expect(page.locator('#prompt')).toHaveValue('My unsent draft');
  // Only the latest reply offers the button, and a normal answer has no notice.
  await expect(notice).toHaveCount(1);await expect(notice.locator('button')).toBeHidden();
  assert.match(JSON.stringify(requests[1].messages.at(-1)),/ended before you gave an answer/);
  assert.match(JSON.stringify(requests[1].messages),/Build the game/);
  // The Continue text tells the model its thinking was lost. Reword it if the engine starts sending it back.
  assert.ok(!JSON.stringify(requests[1].messages).includes('Planning the van'));
  await page.locator('#send').click();
  await expect(notice.last()).toContainText('The model ended its turn without an answer.',{timeout:20000});
  assert.deepEqual(errors,[]);
  console.log('NO ANSWER UI PASS: notice, status, reopen, Continue keeps the draft, only the latest reply can be continued, empty reply.');
}finally{await app?.close();if(!packaged)server.close();api.close();api.closeAllConnections();}
