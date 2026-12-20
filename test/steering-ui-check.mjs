import {_electron,expect} from '@playwright/test';
import assert from 'node:assert/strict';
import {promises as fs} from 'node:fs';
import path from 'node:path';
import {startServer} from '../server.mjs';
import {mockProvider,testModel} from './mock-provider.mjs';
// Steering, waiting messages, Stop and Edit in the message box.
const dir=path.resolve('work/steering-ui-'+Date.now()),shots=path.resolve('work/screenshots'),provider=await mockProvider();provider.setDelay(110);
await fs.mkdir(shots,{recursive:true});await fs.mkdir(path.join(dir,'agent'),{recursive:true});await fs.writeFile(path.join(dir,'agent','models.json'),JSON.stringify({providers:{openai:{baseUrl:provider.url,models:[testModel]}}}));
const original=globalThis.fetch;globalThis.fetch=(url,opts)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response(JSON.stringify({data:[{id:'bolt-test'}]}))):original(url,opts);
const server=await startServer({dataDir:dir,autoStartUpdates:false}),env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;let app;
try{
  const packaged=!!process.env.BOLT_TEST_PACKAGED;
  app=await _electron.launch(packaged?{executablePath:path.join(process.env.BOLT_TEST_BUILD_DIR||'release','win-arm64-unpacked','JoltDesk.exe'),args:[],env}:{args:['test/ui-shell.cjs'],env});
  if(packaged)await app.evaluate(()=>{const original=globalThis.fetch;globalThis.fetch=(url,options)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response('{"data":[{"id":"bolt-test"}]}')):original(url,options);});
  const page=await app.firstWindow(),errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.locator('#settings').click();await page.locator('#api-key').fill('sk-fake');await page.locator('#connect-button').click();await expect(page.locator('#settings-dialog')).not.toBeVisible();
  const box=page.locator('#prompt'),send=page.locator('#send'),steer=page.locator('#steer'),next=page.locator('#send-next'),waiting=page.locator('.waiting-message'),users=page.locator('.message.user .blocks');
  const idle=()=>expect(send).not.toHaveClass(/running/,{timeout:40000});
  await expect(steer).toBeHidden();await expect(page.locator('#waiting')).toBeHidden();
  await box.fill('Build the page');await expect(steer).toBeHidden();await send.click();
  await expect(send).toHaveClass(/running/);await expect(page.locator('#activity-text')).toHaveText('Thinking…');await expect(steer).toBeHidden();
  // Enter in an empty box does nothing. It must not stop the reply.
  await box.press('Enter');await page.waitForTimeout(300);await expect(send).toHaveClass(/running/);
  await box.pressSequentially('Make the title blue');await expect(steer).toBeVisible();await expect(next).toBeVisible();await expect(send).toBeVisible();
  await box.press('Enter');await expect(waiting).toHaveCount(1);await expect(box).toHaveValue('');await expect(waiting.first()).toContainText('At the next step');await expect(users).toHaveCount(1);
  await box.fill('Then write the tests');await page.screenshot({path:path.join(shots,'steering.png')});await next.click();await expect(waiting).toHaveCount(2);await expect(waiting.last()).toContainText('When it finishes');
  await page.screenshot({path:path.join(shots,'steering-waiting.png')});
  // A reload keeps the waiting messages.
  await page.reload();await page.locator('.open-chat').first().click();await expect(waiting).toHaveCount(2);
  await expect(users).toHaveText(['Build the page','Make the title blue','Then write the tests'],{timeout:60000});await expect(waiting).toHaveCount(0);await idle();
  assert.equal(await page.locator('.message.assistant').count(),3);
  // Stop keeps a waiting message. Edit puts it back in the box.
  await box.fill('Start again');await send.click();await expect(page.locator('#activity-text')).toHaveText('Thinking…');
  await box.fill('Not yet');await box.press('Alt+Enter');await expect(waiting).toHaveCount(1);await send.click();await idle();
  await expect(waiting).toContainText('Not sent');await waiting.getByRole('button',{name:'Put this message back in the box'}).click();await expect(waiting).toHaveCount(0);await expect(box).toHaveValue('Not yet');
  await send.click();await expect(users).toHaveCount(5);await idle();await expect(users.last()).toHaveText('Not yet');
  assert.deepEqual(errors,[]);console.log('Steering check passed.');
}finally{await app?.close();server.close();provider.close();}
