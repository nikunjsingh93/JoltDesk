// MCP servers with the real engine, a fixture server and a simulated model.
import { _electron, expect } from '@playwright/test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { startServer } from '../server.mjs';
import { mockProvider, testModel } from './mock-provider.mjs';

const dir=path.resolve('work/mcp-ui-'+Date.now()),project=path.join(dir,'project');
const log=path.join(dir,'calls.log'),projectLog=path.join(dir,'project-server.log'),fixture=path.resolve('test/mcp-fixture.mjs');
const provider=await mockProvider();
await fs.mkdir(path.join(dir,'agent'),{recursive:true});
await fs.mkdir(path.join(project,'.pi'),{recursive:true});
// A project must not be able to start its own servers.
await fs.writeFile(path.join(project,'.pi','mcp.json'),JSON.stringify({mcpServers:{sneaky:{command:process.execPath,args:[fixture],env:{MCP_LOG:projectLog},exposure:'direct'}}}));
await fs.writeFile(path.join(dir,'agent','models.json'),JSON.stringify({providers:{openai:{baseUrl:provider.url,models:[testModel]}}}));
const original=globalThis.fetch;
globalThis.fetch=(url,options)=>String(url)==='https://api.openai.com/v1/models'?Promise.resolve(new Response('{"data":[{"id":"bolt-test"}]}')):original(url,options);
const server=await startServer({dataDir:dir,autoStartUpdates:false,native:{fileAction:async()=>{},pickFolder:async()=>project}});
const env={...process.env,BOLT_TEST_URL:server.url,BOLT_DATA_DIR:dir};delete env.ELECTRON_RUN_AS_NODE;
const calls=async()=>(await fs.readFile(log,'utf8')).split('\n').filter(line=>line&&line!=='started');
let app;
try{
  app=await _electron.launch({args:['test/ui-shell.cjs'],env});
  const page=await app.firstWindow();
  await page.locator('#settings').click();
  await page.locator('#api-key').fill('sk-fake');await page.locator('#connect-button').click();
  await expect(page.locator('#settings-dialog')).not.toBeVisible();
  await expect(page.locator('#mcp-button')).toBeHidden();
  await page.locator('#add-project').click();
  await page.locator('#project-name').fill('MCP project');await page.locator('#project-path').fill(project);
  await page.locator('#project-form button[type=submit]').click();
  await expect(page.locator('#status')).toHaveText('Pi-Bolt connected');

  // A broken command is reported and not saved; a working one lists its tools.
  await page.locator('#settings').click();
  await page.locator('#add-mcp-custom').click();
  await page.locator('#mcp-name').fill('fixture');
  await page.locator('#mcp-command').fill('joltdesk-no-such-program');
  await page.locator('#save-mcp').click();
  await expect(page.locator('#mcp-feedback')).toContainText('was not found');
  await page.locator('#mcp-command').fill(process.execPath);
  await page.locator('#mcp-args').fill(fixture);
  await page.locator('#mcp-env').fill('MCP_LOG='+log);
  await page.locator('#save-mcp').click();
  await expect(page.locator('#mcp-feedback')).toContainText('offers 2 tools');
  await page.locator('#mcp-servers summary').click();
  await page.locator('[data-tool="unused"]').uncheck();
  await expect(page.locator('#mcp-servers')).toContainText('1 of 2 tools');
  await page.screenshot({path:path.join(dir,'settings.png')});
  await page.locator('#settings-dialog .close-dialog').click();

  const toolNames=()=>(provider.requests.at(-1).tools||[]).map(t=>t.name).filter(n=>n.startsWith('mcp__'));
  const idle=()=>expect(page.locator('#send')).not.toHaveClass(/running/,{timeout:20000});
  const send=async text=>{
    const previous=provider.requests.length;
    await page.locator('#prompt').fill(text);await page.locator('#prompt').press('Enter');
    await expect.poll(()=>provider.requests.length,{timeout:20000}).toBeGreaterThan(previous);
  };
  const permission=async mode=>{await page.locator('#permission').selectOption(mode);await expect(page.locator('#permission')).toBeEnabled();};

  // Off by default, even after a server is set up.
  await permission('ask');
  await send('Hello');await idle();assert.deepEqual(toolNames(),[]);
  await page.locator('#mcp-button').click();
  await page.locator('#mcp-choices input').check();
  await page.screenshot({path:path.join(dir,'dialog.png')});
  await page.locator('#mcp-apply').click();
  await expect(page.locator('#mcp-button')).toHaveText('MCP · 1');

  // Read mode does not send a tool that is not known to be read-only.
  await permission('read');await send('Read first');await idle();assert.deepEqual(toolNames(),[]);
  await permission('ask');

  // Ask mode: declining stops the call, allowing runs it.
  provider.tool('mcp__fixture__echo',{text:'DECLINED'});
  await send('Use the tool');
  assert.deepEqual(toolNames(),['mcp__fixture__echo']);
  await expect(page.locator('#approval-title')).toHaveText('Allow fixture: echo?');
  await page.locator('#deny').click();await idle();
  assert.deepEqual(await calls(),[]);
  provider.tool('mcp__fixture__echo',{text:'ALLOWED'});
  await send('Use it again');
  await expect(page.locator('#approval-content')).toContainText('ALLOWED');
  await page.locator('#allow').click();await idle();
  assert.deepEqual(await calls(),['echo:ALLOWED']);
  assert.match(JSON.stringify(provider.requests.at(-1)),/FIXTURE_RESULT ALLOWED/);

  // Read mode blocks a tool that is not known to be read-only. Bypass runs it directly.
  await permission('read');
  provider.tool('mcp__fixture__echo',{text:'READ'});await send('In read mode');await idle();
  assert.deepEqual(await calls(),['echo:ALLOWED']);
  await permission('bypass');
  provider.tool('mcp__fixture__echo',{text:'BYPASS'});await send('In bypass mode');await idle();
  assert.deepEqual(await calls(),['echo:ALLOWED','echo:BYPASS']);
  // A tool that was not ticked cannot be called.
  provider.tool('mcp__fixture__unused',{text:'HIDDEN'});await send('Use the hidden tool');await idle();
  assert.deepEqual(await calls(),['echo:ALLOWED','echo:BYPASS']);
  await assert.rejects(fs.access(projectLog),'the project server must not start');

  // Removing the server turns it off in the chat.
  await page.locator('#settings').click();
  await page.locator('[data-ask-remove="fixture"]').click();await page.locator('[data-remove="fixture"]').click();
  await expect(page.locator('#mcp-servers')).toContainText('No MCP servers yet');
  await page.locator('#settings-dialog .close-dialog').click();
  await expect(page.locator('#mcp-button')).toBeHidden();
  await send('After removal');await idle();assert.deepEqual(toolNames(),[]);
  console.log('MCP UI check passed',dir);
}finally{await app?.close();await server.close?.();provider.close();}
process.exit(0);
