import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PRESETS, makeServer, launchSpec, inspectServer, engineServers, resolveProgram } from '../mcp.mjs';

const fixture=path.resolve('test/mcp-fixture.mjs');
const custom=extra=>makeServer({name:'fixture',command:process.execPath,args:[fixture],...extra});

test('a server lists all tool pages with token estimates',async()=>{
  const tools=await inspectServer(launchSpec(await custom()),{timeout:15000});
  assert.deepEqual(tools.map(t=>t.name),['echo','unused']);
  assert.ok(tools.every(t=>t.tokens>0));
});
test('a server that fails reports its own error',async()=>{
  const server=await custom({args:['-e','console.error("BROKEN_SERVER");process.exit(3)']});
  await assert.rejects(inspectServer(launchSpec(server),{timeout:15000}),/code 3[\s\S]*BROKEN_SERVER/);
});
test('only selected tools are exposed to the model',async()=>{
  const server={...await custom(),selected:['echo']};
  const {active}=engineServers([server],['fixture'],{safeCwd:'safe',chatCwd:'chat'});
  assert.equal(active.fixture.config.exposure,'hidden');
  assert.deepEqual(active.fixture.config.toolExposure,{echo:'direct'});
  assert.equal(active.fixture.config.cwd,'chat');
  assert.deepEqual(engineServers([server],[],{}).active,{});
});
test('a missing command is a problem for that server only',async()=>{
  const missing=await custom({command:'joltdesk-no-such-program'});
  const {active,problems}=engineServers([missing],['fixture'],{});
  assert.deepEqual(active,{});assert.match(problems[0],/was not found/);
});
test('names and environment variables are checked',async()=>{
  await assert.rejects(custom({name:'Bad Name'}),/lowercase/);
  await assert.rejects(custom({name:'blender'}),/reserved/);
  await assert.rejects(custom({env:{'A-B':'1'}}),/not a valid environment/);
});
test('presets keep to their own tools and start outside the project',async()=>{
  const dir=await fs.mkdtemp(path.join(tmpdir(),'jolt-mcp-'));
  const program=path.join(dir,process.platform==='win32'?'Godot_v4.exe':'Godot_v4');
  await fs.writeFile(program,'');await fs.writeFile(path.join(dir,'Godot_v4_console.exe'),'');
  assert.equal(await resolveProgram(dir),program);
  const server=await makeServer({preset:'godot',path:dir});
  assert.equal(server.env.GODOT_PATH,program);
  assert.deepEqual(server.selected,PRESETS.godot.tools);
  assert.equal(launchSpec({...server,command:process.execPath},{safeCwd:'safe',chatCwd:'chat'}).cwd,'safe');
  await assert.rejects(makeServer({preset:'godot',path:path.join(dir,'missing')}),/not found/);
  await fs.rm(dir,{recursive:true});
});
