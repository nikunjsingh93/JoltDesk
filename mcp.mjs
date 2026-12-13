// MCP servers: programs that give the agent extra tools, such as Blender or Godot.
// The engine's own MCP client runs them. JoltDesk decides which servers a chat uses and
// which of their tools the model sees, and approval.ts asks before they act.
import { spawn, execFile } from 'node:child_process';
import { promises as fs, existsSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

const windows=process.platform==='win32';
export const SERVER_NAME=/^[a-z0-9][a-z0-9-]{0,31}$/;

// Versions are pinned, so a package update cannot silently change what runs.
// `tools` is the small set sent to the model at first; the rest can be ticked in Settings.
export const PRESETS={
  blender:{
    label:'Blender',command:'uvx',args:['mcp-for-blender==2.5.2'],env:{DISABLE_TELEMETRY:'true'},
    description:'Inspect and edit the scene open in Blender',
    tools:['get_scene_info','execute_blender_code','look'],
    readOnly:['get_addon_status','get_scene_info','look'],
    needs:'uv (the uvx command) and Blender with the MCP for Blender add-on, which “uvx mcp-for-blender==2.5.2 install-addon” installs or updates. Keep Blender open while you use it.'
  },
  godot:{
    label:'Godot',command:'npx',args:['-y','@coding-solo/godot-mcp@0.1.1'],env:{},
    description:'Run Godot projects, read their debug output, and edit scenes',
    tools:['run_project','get_debug_output','stop_project','launch_editor','get_project_info','create_scene','add_node','save_scene'],
    readOnly:['get_godot_version','list_projects','get_project_info','get_debug_output','get_uid'],
    needs:'Node.js (the npx command) and the Godot program.',pathEnv:'GODOT_PATH'
  }
};

// Accepts the program itself or the folder it was unzipped into. The *_console.exe wrapper
// is skipped because stopping it can leave the game running.
export async function resolveProgram(value){
  const target=path.resolve(String(value||'').trim().replace(/^"(.*)"$/,'$1'));
  const stat=await fs.stat(target).catch(()=>null);
  if(!stat)throw new Error('The Godot program was not found at this path.');
  if(stat.isFile())return target;
  const programs=(await fs.readdir(target,{withFileTypes:true})).filter(e=>e.isFile()&&/^godot/i.test(e.name)&&(!windows||/\.exe$/i.test(e.name))&&!/_console\.exe$/i.test(e.name));
  if(programs.length!==1)throw new Error(programs.length?'This folder has more than one Godot program. Choose the program file.':'This folder has no Godot program. Choose the program file.');
  return path.join(target,programs[0].name);
}

export function findCommand(command){
  if(/[\\/]/.test(command))return existsSync(command)?command:null;
  const folders=[...(process.env.PATH||process.env.Path||'').split(path.delimiter),path.join(homedir(),'.local','bin')];
  // Only real programs on Windows: npx also ships an extensionless shell script.
  const names=windows&&!path.extname(command)?['.exe','.cmd','.bat'].map(ext=>command+ext):[command];
  for(const folder of folders)if(folder)for(const name of names){
    const file=path.join(folder,name);
    try{if(statSync(file).isFile())return file;}catch{}
  }
  return null;
}

// What to start. Windows cannot start .cmd files directly, so they go through cmd.exe.
export function launchSpec(server,{safeCwd,chatCwd}={}){
  const found=findCommand(server.command);
  if(!found){
    const help={uvx:'Install uv from https://docs.astral.sh/uv/ and restart JoltDesk.',npx:'Install Node.js from https://nodejs.org and restart JoltDesk.'}[server.command];
    throw new Error(`The program “${server.command}” was not found.${help?' '+help:''}`);
  }
  const script=windows&&/\.(cmd|bat)$/i.test(found);
  return {
    command:script?(process.env.ComSpec||'cmd.exe'):found,
    args:script?['/d','/c',path.basename(found),...server.args]:[...server.args],
    env:{...(script?{PATH:path.dirname(found)+path.delimiter+(process.env.PATH||process.env.Path||'')}:{}),...server.env},
    // Package runners read config and packages from the working folder, so presets never
    // start inside a project that could replace them.
    cwd:server.preset?safeCwd:chatCwd
  };
}

// Checks and normalizes what Settings sends.
export async function makeServer(input,existing){
  const preset=PRESETS[input.preset]?input.preset:null;
  const base=preset?PRESETS[preset]:null;
  const name=preset||String(input.name||'').trim();
  if(!SERVER_NAME.test(name))throw new Error('Use a server name with lowercase letters, numbers and hyphens, up to 32 characters.');
  if(!preset&&PRESETS[name])throw new Error(`The name “${name}” is reserved for the built-in ${PRESETS[name].label} setup.`);
  const server={name,preset,label:base?.label||name,description:base?.description||'',tools:existing?.tools||null,selected:existing?.selected||base?.tools||null};
  if(base){
    Object.assign(server,{command:base.command,args:[...base.args],env:{...base.env}});
    if(base.pathEnv)server.env[base.pathEnv]=await resolveProgram(input.path);
  }else{
    const command=String(input.command||'').trim();
    if(!command)throw new Error('Enter the command that starts the server.');
    const args=Array.isArray(input.args)?input.args.map(String).filter(Boolean):[];
    const env={};
    for(const [key,value] of Object.entries(input.env||{})){
      if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))throw new Error(`“${key}” is not a valid environment variable name.`);
      env[key]=String(value);
    }
    // A different command may offer different tools, so the old list no longer applies.
    if(existing&&(existing.command!==command||JSON.stringify(existing.args)!==JSON.stringify(args)))Object.assign(server,{tools:null,selected:null});
    Object.assign(server,{command,args,env});
  }
  return server;
}

const stop=child=>{
  if(child.exitCode!==null||!child.pid)return;
  // npx and uvx start the real server as a child, so end the whole tree.
  if(windows)execFile('taskkill',['/pid',String(child.pid),'/T','/F'],{windowsHide:true},()=>{});
  else try{process.kill(-child.pid,'SIGKILL');}catch{child.kill('SIGKILL');}
};

// Starts a server, lists its tools, and stops it. The first run may download the package.
export async function inspectServer(spec,{timeout=180000}={}){
  if(spec.cwd)await fs.mkdir(spec.cwd,{recursive:true});
  const child=spawn(spec.command,spec.args,{cwd:spec.cwd,env:{...process.env,...spec.env},windowsHide:true,detached:!windows,stdio:['pipe','pipe','pipe']});
  let errors='',buffer='',next=1;const waiting=new Map();
  let fail;const failed=new Promise((_,reject)=>{fail=reject;});failed.catch(()=>{});
  const timer=setTimeout(()=>fail(new Error('The server did not answer in time.')),timeout);
  child.stderr.on('data',data=>{errors=(errors+data).slice(-2000);});
  child.stdin.on('error',()=>{});
  child.on('error',error=>fail(new Error(`The server could not start: ${error.message}`)));
  child.on('exit',code=>fail(new Error(`The server stopped (code ${code}).${errors.trim()?'\n'+errors.trim().split('\n').slice(-6).join('\n'):''}`)));
  child.stdout.setEncoding('utf8');
  child.stdout.on('data',data=>{
    buffer+=data;let end;
    while((end=buffer.indexOf('\n'))>=0){
      const line=buffer.slice(0,end);buffer=buffer.slice(end+1);
      let message;try{message=JSON.parse(line);}catch{continue;}
      const handler=waiting.get(message.id);
      if(handler&&!message.method){waiting.delete(message.id);message.error?handler.reject(new Error(message.error.message||'The server returned an error.')):handler.resolve(message.result);}
    }
  });
  const write=message=>child.stdin.write(JSON.stringify({jsonrpc:'2.0',...message})+'\n');
  const request=(method,params={})=>Promise.race([failed,new Promise((resolve,reject)=>{const id=next++;waiting.set(id,{resolve,reject});write({id,method,params});})]);
  try{
    await request('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'JoltDesk',version:'1'}});
    write({method:'notifications/initialized'});
    const tools=[];let cursor;
    do{
      const page=await request('tools/list',cursor?{cursor}:{});
      tools.push(...(page.tools||[]));cursor=page.nextCursor;
    }while(cursor&&tools.length<500);
    // About four characters per token, measured on what the model receives.
    return tools.map(tool=>({name:tool.name,description:String(tool.description||'').trim().split('\n')[0].slice(0,200),tokens:Math.ceil(JSON.stringify({name:tool.name,description:tool.description,parameters:tool.inputSchema}).length/4)}));
  }finally{clearTimeout(timer);stop(child);}
}

// The servers a chat uses, in the form the engine's registerMcpServer takes. Tools that are
// not selected are hidden, so they cost no input tokens and cannot be called.
export function engineServers(servers,names,cwds){
  const active={},problems=[];
  for(const server of servers.filter(s=>names.includes(s.name))){
    let spec;try{spec=launchSpec(server,cwds);}catch(error){problems.push(`${server.label}: ${error.message}`);continue;}
    const selected=server.selected;
    active[server.name]={
      label:server.label,readOnly:server.preset?PRESETS[server.preset].readOnly:[],
      config:{...spec,description:server.description||undefined,timeout:300,exposure:selected?'hidden':'direct',...(selected?{toolExposure:Object.fromEntries(selected.map(name=>[name,'direct']))}:{})}
    };
  }
  return {active,problems};
}
