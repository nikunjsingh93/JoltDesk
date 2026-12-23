import {_electron,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {startServer} from '../server.mjs';
import {mockProvider,testModel} from './mock-provider.mjs';
// A large text file is sent as a note, and the prompt, its copy and a reopened chat stay as before.
const dir=path.resolve('work/large-attachment-ui-'+Date.now()),provider=await mockProvider();
await fs.mkdir(path.join(dir,'agent'),{recursive:true});await fs.writeFile(path.join(dir,'agent','models.json'),JSON.stringify({providers:{openai:{baseUrl:provider.url,models:[testModel]}}}));
const original=globalThis.fetch;globalThis.fetch=(url,opts)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response(JSON.stringify({data:[{id:'bolt-test'}]}))):original(url,opts);
const server=await startServer({dataDir:dir,autoStartUpdates:false}),env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;let app;
try{
  const packaged=!!process.env.BOLT_TEST_PACKAGED;
  app=await _electron.launch(packaged?{executablePath:path.join(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked','JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});
  if(packaged)await app.evaluate(()=>{const original=globalThis.fetch;globalThis.fetch=(url,options)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response('{"data":[{"id":"bolt-test"}]}')):original(url,options);});
  const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.locator('#settings').click();await page.locator('#api-key').fill('sk-fake');await page.locator('#connect-button').click();await expect(page.locator('#settings-dialog')).not.toBeVisible();
  const attach=async()=>{await page.locator('#file-input').setInputFiles({name:'camper_van.html',mimeType:'text/html',buffer:Buffer.from('<p>'+'x'.repeat(1070000))});await expect(page.locator('#attachments')).toContainText('camper_van.html');};
  const idle=()=>expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  // Chat only: the model has no tool to read the file, so nothing is sent.
  await attach();await page.locator('#prompt').fill('Make the van blue');await page.locator('#send').click();
  await expect(page.locator('#toast')).toContainText('Too large to send: camper_van.html');await expect(page.locator('#toast')).toContainText('32,000 tokens');await idle();assert.equal(provider.requests.length,0);
  await page.locator('#permission').selectOption('read');
  const thought='First I look at the van and then I find its paint colour in the page.';provider.setThought(thought);provider.setDelay(250);
  await attach();await page.locator('#prompt').fill('Make the van red');await page.locator('#send').click();
  await expect(page.locator('#toast')).toHaveText('camper_van.html is large, so the model will read it in parts.');
  await fs.mkdir('work/screenshots',{recursive:true});await page.screenshot({path:'work/screenshots/joltdesk-large-attachment.png'});
  // Reopen the chat while the reply is streaming.
  await expect(page.locator('.thinking-body')).toContainText('First I');await page.reload();
  await page.locator('#chats .open-chat').first().click({timeout:5000});
  await expect(page.locator('.thinking-body')).toContainText('paint colour',{timeout:15000});await idle();
  assert.equal((await page.locator('.thinking-body').textContent()).trim(),thought);
  const sent=JSON.stringify(provider.requests.at(-1).input);assert.ok(sent.length<20000);assert.ok(sent.includes('The content was left out'));
  // The reopened prompt copies as it was typed.
  await page.evaluate(()=>{navigator.clipboard.writeText=async text=>{window.copied=text;};});
  const user=page.locator('.message.user').last();await user.hover();await user.locator('[data-prompt-action="copy"]').click();
  assert.equal(await page.evaluate(()=>window.copied),'Make the van red');assert.deepEqual(errors,[]);
  console.log('LARGE ATTACHMENT UI PASS: error without file tools, notice, reopening while streaming, and copying the prompt.');
}finally{await app?.close();server.close();provider.close();globalThis.fetch=original;}
