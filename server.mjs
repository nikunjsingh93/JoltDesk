import {createMessageQueue} from './message-queue.mjs';
import express from 'express';
import { WebSocketServer } from 'ws';
import { createServer } from 'node:http';
import { randomBytes, randomUUID } from 'node:crypto';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Rpc, findBinary } from './rpc.mjs';
import { EngineManager } from './engine-updater.mjs';
import { ASSUMED_CONTEXT, LOCAL_PROVIDER, OPENAI_CONNECTION, normalizeBaseUrl, optionalInteger, credentialId, discoverLocal, studioStatus, studioLoading, studioContextFor, studioVisionFor, fetchPicture, fetchSong } from './connections.mjs';
import { completedMetrics } from './public/reply-metrics.mjs';
import {makeRuntime,reduceBackground,collectInspector} from './public/chat-runtime.mjs';
import { createCheckpoints } from './checkpoints.mjs';
import { storeAttachment, archiveAttachments, attachmentBudget, filesToLeaveOut, largeFileNote, tooLargeError, largeFilesNotice } from './attachments.mjs';
import { attachmentKind, unsupportedAttachment } from './public/attachment-types.mjs';
import { delegateTasks } from './subagents.mjs';
import * as gitOps from './git.mjs';
import { createTerminals } from './terminal.mjs';
import { PRESETS as MCP_PRESETS, makeServer, launchSpec, inspectServer, engineServers } from './mcp.mjs';
import { listSkills, projectSkillRoots, createSkill, importSkill, removeSkill } from './skills.mjs';
const COMPACT_TIMEOUT=2*60*60*1000;

const root=path.dirname(fileURLToPath(import.meta.url));
const appVersion=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8')).version;
export async function startServer({port=0,dataDir=path.join(root,'.bolt-data'),vault,native,engineDir,requireBundled=false,autoStartUpdates=true,updateFetcher,hosted}={}) {
  // `hosted` (hosted.mjs) is set only for the browser version that other devices open.
  if(hosted)vault=hosted.vault;
  // Web search and the browser: Electron's in the desktop app, the server's Chromium in hosted mode.
  const tools=hosted?{webTools:hosted.webTools,browser:hosted.browser}:native;
  const workspaceDir=hosted?.workspaceDir||path.join(dataDir,'workspace');
  await fs.mkdir(dataDir,{recursive:true});
  const agentDir=path.join(dataDir,'agent'),sessionDir=path.join(dataDir,'sessions');
  await fs.mkdir(agentDir,{recursive:true});await fs.mkdir(sessionDir,{recursive:true});
  await fs.writeFile(path.join(agentDir,'settings.json'),JSON.stringify({defaultProjectTrust:'never',enableTelemetry:false}));
  let startupRefresh=null;
  let key='',models=[],connected=false,connectionError=null,connectionNote='',meta={projects:[],chats:[],binary:''},secrets={};
  const stored=await vault?.get()||'';
  if(stored){try{const parsed=JSON.parse(stored);if(parsed.version===2)secrets=parsed.keys||{};}catch{secrets.openai=stored;}}
  const sessionKeys={...secrets};
  try{meta={...meta,...JSON.parse(await fs.readFile(path.join(dataDir,'workspace.json'),'utf8'))};}catch{}
  meta.chats=meta.chats.filter(c=>!meta.deletedChatIds?.includes(c.id));
  let recovered=false;
  for(const file of await fs.readdir(sessionDir)){
    const id=/_([a-zA-Z0-9][a-zA-Z0-9._-]*)\.jsonl$/.exec(file)?.[1];
    if(!id||meta.deletedChatIds?.includes(id)||meta.chats.some(c=>c.id===id))continue;
    try{
      const rows=(await fs.readFile(path.join(sessionDir,file),'utf8')).split('\n').slice(0,250).filter(Boolean).map(l=>JSON.parse(l));
      const head=rows.find(r=>r.type==='session'),first=rows.find(r=>r.message?.role==='user');if(!first||head?.id!==id)continue;
      const text=typeof first.message.content==='string'?first.message.content:first.message.content.filter(c=>c.type==='text').map(c=>c.text).join(' ');
      const model=rows.filter(r=>r.type==='model_change').at(-1)?.modelId;
      const thinking=rows.filter(r=>r.type==='thinking_level_change').at(-1)?.thinkingLevel;
      meta.chats.unshift({id,title:text.slice(0,55)||'Recovered conversation',projectId:meta.projects.find(p=>p.path===head.cwd)?.id||null,mode:'ask',model,thinking,createdAt:Date.parse(head.timestamp)||Date.now(),recovered:true});recovered=true;
    }catch{}
  }
  let connection=meta.connection||{...OPENAI_CONNECTION};
  if(connection.provider==='local')connection.baseUrl=normalizeBaseUrl(connection.baseUrl);
  const connectionName=c=>c.provider==='openai'?'OpenAI':new URL(c.baseUrl).hostname;
  const legacyConnections=!Array.isArray(meta.connections);let migratedConnections=legacyConnections;
  if(legacyConnections)meta.connections=[];
  if(legacyConnections&&meta.connection&&!meta.connections.some(c=>c.id===connection.id||credentialId(c)===credentialId(connection))){connection={...connection,id:randomUUID(),name:connection.name||connectionName(connection)};meta.connections.push({...connection,models:[]});}
  for(const endpoint of Object.keys(secrets)){
    if(endpoint!=='openai'&&!endpoint.startsWith('local@'))continue;
    try{const c=endpoint==='openai'?{...OPENAI_CONNECTION}:{provider:'local',baseUrl:normalizeBaseUrl(endpoint.slice(6)),profile:'llamacpp',thinking:'auto',autoConnect:true};
      if(!meta.connections.some(p=>credentialId(p)===credentialId(c))){meta.connections.push({...c,id:randomUUID(),name:connectionName(c),models:[],recovered:true});migratedConnections=true;}
    }catch{}
  }
  const activeProfile=meta.connections.find(c=>c.id===connection.id||credentialId(c)===credentialId(connection));
  if(activeProfile){connection={...connection,id:activeProfile.id,name:activeProfile.name};meta.connection=connection;for(const chat of meta.chats)if(!chat.connectionId){chat.connectionId=connection.id;migratedConnections=true;}}
  for(const c of meta.connections)if(c.provider==='local'&&(c.maxTokens==null||c.maxTokens==='')){c.maxTokens='auto';migratedConnections=true;}
  if(connection.provider==='local'&&(connection.maxTokens==null||connection.maxTokens==='')){connection.maxTokens='auto';meta.connection=connection;migratedConnections=true;}
  key=secrets[credentialId(connection)]||'';
  let engine;
  const bundledDir=engineDir||path.join(root,'engine-bundle');
  const hasBundle=await fs.access(path.join(bundledDir,'bundle-meta.json')).then(()=>true,()=>false);
  if(requireBundled&&!hasBundle)throw new Error('The bundled engine is missing. Reinstall JoltDesk.');
  if(hasBundle){
    engine=await new EngineManager({bundledDir,dataDir,fetcher:updateFetcher,verifyEngine:async binary=>{
      const rpc=new Rpc({binary,cwd:dataDir,agentDir,sessionDir,sessionId:'engine-health',mode:'chat'});
      try{
        const state=await rpc.command('get_state');const catalog=await rpc.command('get_available_models');
        if(!state.sessionId||!Array.isArray(catalog.models))throw new Error('Updated engine is incompatible with this GUI.');
        await rpc.command('get_available_thinking_levels');
      }finally{if(!rpc.closed)await new Promise(resolve=>{rpc.child.once('close',resolve);rpc.close();});}
    }}).init();
  }
  const selectedBinary=()=>meta.binary?findBinary(meta.binary):engine?.binary()||findBinary();
  let saveQueue=Promise.resolve();
  const save=()=>{saveQueue=saveQueue.catch(()=>{}).then(async()=>{
    try{const disk=JSON.parse(await fs.readFile(path.join(dataDir,'workspace.json'),'utf8'));meta.deletedChatIds=[...new Set([...(meta.deletedChatIds||[]),...(disk.deletedChatIds||[])])];const ids=new Set(meta.chats.map(c=>c.id));meta.chats.push(...(disk.chats||[]).filter(c=>!ids.has(c.id)));}catch{}
    meta.chats=meta.chats.filter(c=>!meta.deletedChatIds?.includes(c.id));
    const file=path.join(dataDir,'workspace.json'),temporary=file+'.tmp';await fs.writeFile(temporary,JSON.stringify(meta,null,2));await fs.rename(temporary,file);
  });return saveQueue;};
  if(recovered||migratedConnections)await save();
  const token=randomBytes(32).toString('hex'),app=express(),http=createServer(app),wss=new WebSocketServer({noServer:true});
  const runners=new Map(),subscribers=new Map(),starting=new Map(),workerApprovals=new Map();
  const metricsDir=path.join(dataDir,'reply-metrics');await fs.mkdir(metricsDir,{recursive:true});
  const checkpoints=createCheckpoints(path.join(dataDir,'checkpoints'));
  const restoreNotes=new Map();
  // Messages sent while a chat is working.
  const queue=createMessageQueue({broadcast:(id,event)=>broadcast(id,event),runner:id=>runners.get(id),start:(...args)=>startPrompt(...args),prepare:(...args)=>prepareMessage(...args)});
  // Unsloth Studio reports the loaded model's real context at /v1/status. A reply or a
  // freshly started chat proves which model is loaded, so check again then and keep
  // the confirmed value. The chat's engine restarts with it before its next message.
  // While a request waits for its first token, poll Unsloth's status so the real
  // context limit appears during prompt processing rather than after the reply.
  function watchStudioContext(chat,rpc){
    const profile=meta.connections.find(c=>c.id===rpc.boundConnection?.id);
    const model=(profile?.models||[]).find(m=>m.id===chat.model);
    if(!profile||profile.provider!=='local'||profile.contextWindow||!model||model.studio===false||rpc.studioWatch)return;
    if(model.contextWindowEstimated===false&&model.input)return;
    const started=Date.now();
    const tick=async()=>{
      rpc.studioWatch=null;
      if(!rpc.busy||rpc.firstDelta!==null||Date.now()-started>600000)return;
      await refreshStudioContext(chat,rpc).catch(()=>{});
      const current=(meta.connections.find(c=>c.id===profile.id)?.models||[]).find(m=>m.id===chat.model);
      if(current&&current.contextWindowEstimated===false)return;
      rpc.studioWatch=setTimeout(tick,3000);
    };
    rpc.studioWatch=setTimeout(tick,1500);
  }
  function watchStudioLoading(chat,rpc){
    const profile=meta.connections.find(c=>c.id===rpc.boundConnection?.id);
    const model=(profile?.models||[]).find(m=>m.id===chat.model);
    if(profile?.provider!=='local'||model?.studio!==true)return;
    const request=rpc.requestStartedAt;let last=false;
    const tick=async()=>{
      if(!rpc.busy||rpc.requestStartedAt!==request||rpc.firstDelta!==null||rpc.promptProgressSeen)return;
      const loading=await studioLoading(profile,rpc.keySnapshot,model);
      if(!rpc.busy||rpc.requestStartedAt!==request||rpc.firstDelta!==null||rpc.promptProgressSeen)return;
      const active=loading===true;
      if(active!==last){last=active;broadcast(chat.id,{type:'model_loading',loading:active});}
      setTimeout(tick,1500);
    };
    tick();
  }
  async function refreshStudioContext(chat,rpc){
    const profile=meta.connections.find(c=>c.id===rpc.boundConnection?.id);
    if(!profile||profile.provider!=='local')return;
    const model=(profile.models||[]).find(m=>m.id===chat.model);
    // Models saved before this check existed have no studio flag yet, so they are checked too.
    if(!model||model.studio===false)return;
    const status=await studioStatus(profile,rpc.keySnapshot);
    // A context window set by the user stays; image support still follows the server.
    const size=profile.contextWindow?null:studioContextFor(status,model),vision=studioVisionFor(status,model);
    const sizeChanged=!!size&&(size!==model.contextWindow||!!model.contextWindowEstimated);
    const visionChanged=typeof vision==='boolean'&&vision!==!!model.input?.includes('image');
    if(!sizeChanged&&!visionChanged)return;
    const apply=entry=>{
      if(!entry)return;
      if(sizeChanged){entry.contextWindow=size;entry.contextWindowEstimated=false;if(profile.maxTokens==='auto')entry.maxTokens=size;}
      if(visionChanged)entry.input=vision?['text','image']:['text'];
    };
    apply(model);
    profile.revision=(profile.revision||0)+1;
    if(connection.id===profile.id){apply(models.find(m=>m.id===model.id));connection.revision=profile.revision;meta.connection=connection;}
    await save();
    for(const id of subscribers.keys())broadcast(id,{type:'config_changed'});
  }
  const terminals=createTerminals({emit:(chatId,event)=>broadcast(chatId,event)});
  const outputText=result=>Array.isArray(result?.content)?result.content.filter(c=>c.type==='text').map(c=>c.text).join(''):undefined;
  const chatCwd=chat=>meta.projects.find(project=>project.id===chat.projectId)?.path||workspaceDir;
  // Closes the running turn's checkpoint and tells open windows to refresh Changes.
  const finishTurn=(chatId,rpc)=>{
    const turn=rpc.turn;if(!turn)return;rpc.turn=null;
    checkpoints.finish(turn).then(()=>broadcast(chatId,{type:'checkpoints_changed'})).catch(()=>{});
  };
  const metricCache=new Map(),metricWrites=new Map();
  async function replyMetrics(id){if(!metricCache.has(id)){try{metricCache.set(id,JSON.parse(await fs.readFile(path.join(metricsDir,id+'.json'),'utf8')));}catch{metricCache.set(id,{});}}return metricCache.get(id);}
  let auditQueue=Promise.resolve();
  const audit=(event)=>{auditQueue=auditQueue.then(async()=>{const file=path.join(dataDir,'diagnostics.jsonl');try{if((await fs.stat(file)).size>2000000)await fs.rename(file,path.join(dataDir,'diagnostics.previous.jsonl'));}catch{}await fs.appendFile(file,JSON.stringify({at:new Date().toISOString(),...event})+'\n');}).catch(()=>{});};
  const broadcast=(id,event)=>{const rpc=runners.get(id);if(rpc){event.seq=++rpc.eventSeq;if(rpc.viewState)reduceBackground(rpc.viewState,event);}for(const ws of subscribers.get(id)||[]) if(ws.readyState===1)ws.send(JSON.stringify(event));};
  // After a compaction the engine reports the context size as unknown until the next reply.
  // Use its own estimate, or the size of the kept messages if the engine restarted since.
  async function sessionStats(rpc){
    const stats=await rpc.command('get_session_stats'),usage=stats?.contextUsage;
    if(!usage||usage.tokens!==null)return stats;
    let estimate=rpc.compactedTokens;
    if(!(estimate>0)){
      const {messages}=await rpc.command('get_messages');
      if(messages.some(m=>m.role==='compactionSummary'))estimate=Math.ceil(messages.reduce((n,m)=>n+JSON.stringify(m.content??m.summary??'',(key,value)=>key==='data'?undefined:value).length,0)/4);
    }
    return estimate>0?{...stats,contextUsage:{...usage,estimatedTokens:estimate}}:stats;
  }
  const endpointStatuses=new Map(),endpointChecks=new Map();
  const config=()=>({version:appVersion,refreshing:!!startupRefresh,instructions:meta.instructions||'',connected,connection,connections:meta.connections.map(c=>({...c,status:endpointStatuses.get(c.id)||{state:'saved'},hasSavedKey:!!secrets[credentialId(c)],hasSessionKey:!!sessionKeys[credentialId(c)]})),runningChats:[...runners].filter(([,r])=>r.busy).map(([id])=>id),connectionError,connectionNote,preferredModel:meta.preferredModels?.[credentialId(connection)]||null,hasSavedKey:!!secrets[credentialId(connection)],secureStorage:!!vault,models,projects:meta.projects,chats:meta.chats,binary:selectedBinary(),native:!!native,hosted:hosted?.publicConfig(),webAvailable:!!tools?.webTools,browserAvailable:!!tools?.browser,engine:engine?.status()||null,customEngine:!!meta.binary});
  function rememberProfile(){if(!connection.id)return;const i=meta.connections.findIndex(c=>c.id===connection.id);const p={...connection,models};if(i<0)meta.connections.push(p);else meta.connections[i]=p;meta.connection=connection;if(connected)endpointStatuses.set(connection.id,{state:'connected',checkedAt:Date.now()});}
  async function checkEndpoint(profile){
    if(endpointChecks.has(profile.id))return endpointChecks.get(profile.id);
    const old=endpointStatuses.get(profile.id);if(old?.checkedAt&&Date.now()-old.checkedAt<30000)return old;
    const scope=credentialId(profile),candidate=sessionKeys[scope]||'';
    const task=(async()=>{let state='unavailable';try{
      const r=await fetch(profile.baseUrl+'/models',{headers:candidate?{Authorization:'Bearer '+candidate}:{},redirect:'error',signal:AbortSignal.timeout(8000)});
      if(r.status===401||r.status===403)state=candidate?'check-key':'key-required';
      else if(r.ok){const data=await r.json();if(Array.isArray(data.data)||Array.isArray(data.models))state='connected';}
    }catch{}
    const status={state,checkedAt:Date.now()};if(meta.connections.some(c=>c.id===profile.id)&&(sessionKeys[scope]||'')===candidate)endpointStatuses.set(profile.id,status);return status;
    })();endpointChecks.set(profile.id,task);try{return await task;}finally{endpointChecks.delete(profile.id);}
  }
  let changingConnection=false;
  async function changeConnection(work){
    if(changingConnection)throw new Error('An API connection is already changing. Try again in a moment.');
    changingConnection=true;try{return await work();}finally{changingConnection=false;}
  }
  async function activateConnection(profile){
    const {models:cached,...target}=profile;const candidate=sessionKeys[credentialId(target)]||'';
    const result=await connectionModels(target,candidate);
    if(!result.models.length)throw new Error('No compatible chat models found.');
    connection={...target,revision:(target.revision||0)+1,autoConnect:true};key=candidate;models=result.models;connectionNote=result.note;connectionError=null;connected=true;rememberProfile();await save();
  }
  engine?.subscribe(status=>{for(const id of subscribers.keys())broadcast(id,{type:'engine_status',engine:status});});
  async function discover(apiKey,provider='openai') {
    if(engine?.state.installing)throw new Error('The engine is updating. Try again when it finishes.');
    const rpc=new Rpc({binary:selectedBinary(),cwd:dataDir,agentDir,sessionDir,sessionId:'discovery',key:apiKey});
    try {const result=await rpc.command('get_available_models');return result.models.filter(m=>m.provider===provider);}finally{rpc.close();}
  }
  async function accountModels(candidate) {
    const response=await fetch('https://api.openai.com/v1/models',{headers:{Authorization:`Bearer ${candidate}`},signal:AbortSignal.timeout(20000)});
    if(!response.ok)throw new Error(`OpenAI rejected the connection (${response.status}). Check your key and API account.`);
    const available=new Set((await response.json()).data.map(m=>m.id));
    return (await discover(candidate)).filter(m=>available.has(m.id)&&(!m.type||m.type==='chat')).sort((a,b)=>(b.reasoning-a.reasoning)||b.id.localeCompare(a.id,undefined,{numeric:true}));
  }
  async function connectionModels(target,candidate){
    if(target.provider!=='local'){
      if(!candidate)throw new Error('Paste your OpenAI API key.');
      return {models:await accountModels(candidate),note:''};
    }
    const local=await discoverLocal(target,candidate);
    const modelFile=path.join(agentDir,'models.json');let original=null,parsed={};
    try{original=await fs.readFile(modelFile,'utf8');parsed=JSON.parse(original);}catch{}
    parsed.providers={...parsed.providers,[LOCAL_PROVIDER]:local.definition};
    await fs.writeFile(modelFile,JSON.stringify(parsed,null,2));
    try{
      const catalog=await discover(candidate,LOCAL_PROVIDER);
      if(!catalog.length)throw new Error('No compatible chat models found. The previous API is unchanged.');
      return {models:catalog.map(m=>({...m,thinkingOffLabel:local.definition.models.find(d=>d.id===m.id)?.thinkingOffLabel,contextWindowEstimated:local.estimates[m.id],splashThinkingBudget:!!m.reasoning&&local.splashModels.includes(m.id),studio:local.studioModels.includes(m.id),torc:local.torcModels.includes(m.id)})),note:local.note};
    }catch(e){if(original!==null)await fs.writeFile(modelFile,original);else await fs.rm(modelFile,{force:true});throw e;}
  }
  // ToRc answers at most 4096 tokens when a request has no max_tokens, which truncates a long file write.
  // It clamps a larger value to the room left in its context, so send the model's limit instead of omitting it.
  const usesDefaultOutputCap=p=>(p?.models||[]).some(m=>m.torc);
  async function runner(chat) {
    if(meta.deletedChatIds?.includes(chat.id))throw new Error('This chat has been deleted.');
    if(engine?.state.installing)throw new Error('The engine is updating. Try again when it finishes.');
    const profile=chat.connectionId?meta.connections.find(c=>c.id===chat.connectionId):{...connection,models};
    if(!profile)throw new Error('This chat’s API was removed. Select another API to continue.');
    const skillSet=(await chatSkills(chat)).selected,skillKey=skillSet.join('|');
    const mcpKey=chatMcpKey(chat);
    const existing=runners.get(chat.id);
    if(existing&&(existing.busy||(existing.boundConnection.id===profile.id&&existing.profileRevision===(profile.revision||0)&&existing.instructionsRevision===(meta.instructionsRevision||0)&&existing.skillKey===skillKey&&existing.mcpKey===mcpKey&&existing.workerKey===JSON.stringify(chat.workerSlots||[]))))return existing;
    if(existing){existing.close();runners.delete(chat.id);}
    if(starting.has(chat.id))return starting.get(chat.id);
    const promise=(async()=>{
      const project=meta.projects.find(p=>p.id===chat.projectId);
      const cwd=chat._cwd||project?.path || workspaceDir;await fs.mkdir(cwd,{recursive:true});
      const extension=process.env.BOLT_APPROVAL_PATH || path.join(root,'approval.ts');
      const candidate=sessionKeys[credentialId(profile)]||'';
      // Each chat owns its registry and credential environment. Changing the picker
      // must never redirect a running chat, even when both APIs use the same model ID.
      const isolatedAgentDir=path.join(dataDir,'runners',chat.id,'agent');await fs.mkdir(isolatedAgentDir,{recursive:true});
      let registry={};try{registry=JSON.parse(await fs.readFile(path.join(agentDir,'models.json'),'utf8'));}catch{}
      let profileModels=profile.models||[];
      if(profile.provider==='local'){
        const fields=['id','name','reasoning','input','contextWindow','maxTokens','cost','compat','thinkingLevelMap','samplingParams','samplingParamsByThinkingLevel'];
        let definition;
        // Saved models from older versions may carry a small guessed window; never give
        // the engine less than the generous assumption for an unconfirmed window.
        profileModels=profileModels.map(m=>m.contextWindowEstimated&&m.contextWindow<ASSUMED_CONTEXT?{...m,contextWindow:ASSUMED_CONTEXT,maxTokens:profile.maxTokens==='auto'?ASSUMED_CONTEXT:m.maxTokens}:m);
        if(profileModels.length)definition={baseUrl:profile.baseUrl,api:'openai-completions',apiKey:'$BOLT_LOCAL_API_KEY',authHeader:true,headers:{Accept:'text/event-stream','Accept-Encoding':'identity','Cache-Control':'no-cache'},models:profileModels.map(m=>Object.fromEntries(fields.filter(k=>m[k]!==undefined).map(k=>[k,m[k]])))};
        else {const discovered=await discoverLocal(profile,candidate);definition=discovered.definition;profileModels=definition.models.map(m=>({...m,provider:LOCAL_PROVIDER}));}
        registry.providers={...registry.providers,[LOCAL_PROVIDER]:definition};
      }
      await fs.writeFile(path.join(isolatedAgentDir,'models.json'),JSON.stringify(registry));const personal=path.join(isolatedAgentDir,'AGENTS.md');if(String(meta.instructions||'').trim())await fs.writeFile(personal,meta.instructions);else await fs.rm(personal,{force:true});await fs.copyFile(path.join(agentDir,'settings.json'),path.join(isolatedAgentDir,'settings.json'));
      const webAccess=!chat._worker&&tools?.webTools?{url:`http://127.0.0.1:${http.address().port}/internal/chats/${chat.id}/web`,key:randomBytes(32).toString('hex'),browser:!!tools.browser}:undefined;
      const activeWorkers=(chat.workerSlots||[]).map((slot,slotIndex)=>({...slot,slotIndex})).filter(slot=>slot.enabled!==false);
      const delegateAccess=!chat._worker&&activeWorkers.length?{url:`http://127.0.0.1:${http.address().port}/internal/chats/${chat.id}/delegate`,key:randomBytes(32).toString('hex'),workers:activeWorkers.map(slot=>({number:slot.slotIndex+1,model:slot.model,connection:meta.connections.find(c=>c.id===slot.connectionId)?.name||'Saved connection'}))}:undefined;
      const workerSessions=chat._worker?path.join(dataDir,'workers','sessions'):sessionDir;if(chat._worker)await fs.mkdir(workerSessions,{recursive:true});
      const mcp=chat._worker?{active:{},problems:[]}:engineServers(meta.mcpServers||[],chat.mcpServers||[],{safeCwd:mcpDir,chatCwd:cwd});
      if(Object.keys(mcp.active).length)await fs.mkdir(mcpDir,{recursive:true});
      for(const problem of mcp.problems)broadcast(chat.id,{type:'notice',message:problem});
      const rpc=new Rpc({binary:selectedBinary(),cwd,agentDir:isolatedAgentDir,sessionDir:workerSessions,sessionId:chat.id,key:candidate,mode:chat.mode,extension,serverTimings:profile.provider==='local'&&profile.profile!=='generic',autoOutput:profile.provider==='local'&&profile.maxTokens==='auto'&&!usesDefaultOutputCap(profile),webAccess,skills:skillSet,stableTools:profile.provider==='local',declared:{mode:chat.declaredMode,web:chat.declaredWeb},delegateAccess,mcpServers:mcp.active,checkPages:!!hosted&&!!webAccess?.browser});
      rpc.skillKey=skillKey;rpc.mcpKey=mcpKey;rpc.workerKey=JSON.stringify(chat.workerSlots||[]);rpc.delegateKey=delegateAccess?.key;
      rpc.webKey=webAccess?.key;
      rpc.webPending=0;
      rpc.boundConnection={...profile};rpc.instructionsRevision=meta.instructionsRevision||0;rpc.models=profileModels;rpc.profileRevision=profile.revision||0;rpc.keySnapshot=candidate;
      rpc.viewState=makeRuntime(chat);rpc.eventSeq=0;
      rpc.busy=false;
      rpc.on('event',e=>{
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_STATE:')){rpc.capabilities=JSON.parse(e.message.slice(11));
          // Remember the tools this chat has declared so a restarted engine declares the same set.
          if(rpc.capabilities.declaredMode&&(chat.declaredMode!==rpc.capabilities.declaredMode||!!chat.declaredWeb!==!!rpc.capabilities.declaredWeb)){chat.declaredMode=rpc.capabilities.declaredMode;chat.declaredWeb=!!rpc.capabilities.declaredWeb;save();}audit({type:'permissions',chatId:chat.id,...rpc.capabilities});broadcast(chat.id,{type:'capabilities',...rpc.capabilities});return;}
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_REQUEST:')){
          rpc.requestStarted=performance.now();rpc.requestStartedAt=Date.now();rpc.promptProgressSeen=false;rpc.deltaCount=0;rpc.firstDelta=null;rpc.lastDelta=null;rpc.serverTimings=null;rpc.thinkingStart=null;rpc.thinkingMs=0;
          const requestInfo=JSON.parse(e.message.slice(13));audit({type:'model_request',chatId:chat.id,...requestInfo});
          broadcast(chat.id,{type:'generation_start',model:chat.model,promptEstimate:requestInfo.promptChars>0?Math.ceil(requestInfo.promptChars/4):null,elapsedMs:0,turnElapsedMs:rpc.turnStarted==null?0:performance.now()-rpc.turnStarted,requestStartedAt:rpc.requestStartedAt});
          watchStudioContext(chat,rpc);watchStudioLoading(chat,rpc);return;
        }
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_RESPONSE:')){audit({type:'provider_response',chatId:chat.id,elapsedMs:rpc.requestStarted?performance.now()-rpc.requestStarted:null,...JSON.parse(e.message.slice(14))});return;}
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_SNAPSHOT:')){if(rpc.turn){try{checkpoints.snapshot(rpc.turn,JSON.parse(e.message.slice(14))).catch(()=>{});}catch{}}return;}
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_PROGRESS:')){if(rpc.firstDelta===null){rpc.promptProgressSeen=true;try{broadcast(chat.id,{type:'prompt_progress',...JSON.parse(e.message.slice(14))});}catch{}}return;}
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_COMPACTION:')){try{broadcast(chat.id,{type:'compaction_progress',...JSON.parse(e.message.slice(16))});}catch{}return;}
        if(e.type==='compaction_end'&&e.result)rpc.compactedTokens=Number(e.result.estimatedTokensAfter)||null;
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_TIMINGS:')){rpc.serverTimings=JSON.parse(e.message.slice(13));broadcast(chat.id,{type:'generation_timing',timings:rpc.serverTimings});return;}
        if(e.type==='extension_ui_request'&&e.method==='confirm')rpc.pendingApproval=e.id;
        if(e.type==='message_start'&&e.message?.role==='assistant'){rpc.messageStarted=rpc.requestStarted??performance.now();e.timing={elapsedMs:performance.now()-rpc.messageStarted};}
        if(e.type==='message_update'){
          const elapsedMs=performance.now()-(rpc.requestStarted??rpc.messageStarted??performance.now());
          if(['text_delta','thinking_delta','toolcall_delta'].includes(e.assistantMessageEvent?.type)){rpc.deltaCount++;if(rpc.firstDelta===null)rpc.firstDelta=elapsedMs;rpc.lastDelta=elapsedMs;}
          const kind=e.assistantMessageEvent?.type;if(['thinking_start','thinking_delta'].includes(kind)&&rpc.thinkingStart===null)rpc.thinkingStart=performance.now();
          if(['thinking_end','text_start','text_delta','toolcall_start'].includes(kind)&&rpc.thinkingStart!==null){rpc.thinkingMs+=performance.now()-rpc.thinkingStart;rpc.thinkingStart=null;}
          e.timing={elapsedMs,firstDeltaMs:rpc.firstDelta,thinkingMs:rpc.thinkingMs+(rpc.thinkingStart!==null?performance.now()-rpc.thinkingStart:0),isThinking:rpc.thinkingStart!==null};
        }
        if(e.type==='message_end'&&e.message?.role==='assistant'){
          if(rpc.thinkingStart!==null){rpc.thinkingMs+=performance.now()-rpc.thinkingStart;rpc.thinkingStart=null;}
          e.replyMetrics=completedMetrics(e.message,performance.now()-(rpc.turnStarted??rpc.requestStarted??rpc.messageStarted??performance.now()),{timings:rpc.serverTimings,firstDeltaMs:rpc.firstDelta,lastDeltaMs:rpc.lastDelta,deltaCount:rpc.deltaCount,thinkingMs:rpc.thinkingMs});
          e.replyMetrics.outputLimit=rpc.boundConnection.maxTokens??'auto';
          const write=(metricWrites.get(chat.id)||Promise.resolve()).then(async()=>{const entries=await replyMetrics(chat.id);entries[e.message.timestamp]=e.replyMetrics;await fs.writeFile(path.join(metricsDir,chat.id+'.json'),JSON.stringify(entries));}).catch(()=>{});metricWrites.set(chat.id,write);
          audit({type:'reply_end',chatId:chat.id,stopReason:e.message.stopReason,...e.replyMetrics,firstDeltaMs:rpc.firstDelta,deltaCount:rpc.deltaCount});
        }
        if(e.type==='message_end'&&e.message?.role==='assistant')rpc.lastStop=e.message.stopReason;
        // Windows draw a prompt when it is sent. They draw a message that had to wait when it arrives here.
        if(e.type==='message_end'&&e.message?.role==='user'&&!chat._worker){
          if(rpc.promptPending){rpc.promptPending=false;if(rpc.promptFromQueue)e.fromQueue=true;}
          else{e.fromQueue=true;queue.delivered(chat.id);}
        }
        if(e.type==='agent_start')rpc.busy=true;
        if(['bash','powershell'].includes(e.toolName)){
          if(e.type==='tool_execution_start')terminals.agentStart(chat.id,chatCwd(chat),{id:e.toolCallId,tool:e.toolName,command:e.args?.command});
          if(e.type==='tool_execution_update')terminals.agentOutput(chat.id,e.toolCallId,outputText(e.partialResult));
          if(e.type==='tool_execution_end')terminals.agentEnd(chat.id,e.toolCallId,{text:outputText(e.result),exitCode:e.result?.structuredContent?.exit_code,isError:!!e.isError});
        }
        if(e.type==='agent_settled'){rpc.busy=false;finishTurn(chat.id,rpc);refreshStudioContext(chat,rpc).catch(()=>{});terminals.agentSettled(chat.id);sessionStats(rpc).then(s=>broadcast(chat.id,{type:'stats',data:s})).catch(()=>{});}
        if(e.type==='message_end'&&e.message?.role==='assistant'&&e.message.errorMessage&&e.message.stopReason!=='aborted')broadcast(chat.id,{type:'app_error',message:e.message.errorMessage});
        broadcast(chat.id,e);
        if(e.type==='agent_settled'&&!chat._worker)queue.settled(chat,!e.aborted&&!['error','aborted'].includes(rpc.lastStop)).catch(()=>{});
      });
      rpc.on('closed',message=>{finishTurn(chat.id,rpc);if(runners.get(chat.id)===rpc){runners.delete(chat.id);queue.closed(chat.id);broadcast(chat.id,{type:'engine_closed',message});}});
      await rpc.command('get_state');await rpc.command('prompt',{message:'/bolt-capabilities'});runners.set(chat.id,rpc);refreshStudioContext(chat,rpc).catch(()=>{});return rpc;
    })();starting.set(chat.id,promise);
    try{return await promise;}finally{starting.delete(chat.id);}
  }
  // Set here, not with NODE_ENV, which the agent's commands would inherit.
  if(hosted)app.set('env','production');
  if(hosted)app.use(hosted.guard);
  else app.use((req,res,next)=>{
    if(req.headers.host && !/^127\.0\.0\.1:\d+$/.test(req.headers.host)) return res.status(403).end();
    if(req.headers.origin && req.headers.origin!==`http://${req.headers.host}`)return res.status(403).end();
    res.set('X-Content-Type-Options','nosniff');res.set('Referrer-Policy','no-referrer');res.set('Cross-Origin-Resource-Policy','same-origin');
    res.set('Content-Security-Policy',"default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; media-src 'self' blob:; connect-src 'self' ws://127.0.0.1:*; object-src 'none'; base-uri 'none'; frame-ancestors 'none'");next();
  });
  // Serializes worker approval dialogs while allowing worker execution in parallel.
  function nextWorkerApproval(parentId){
    const queue=workerApprovals.get(parentId);if(!queue?.length)return;
    const entry=queue[0];if(entry.shown)return;entry.shown=true;
    broadcast(parentId,{...entry.event,id:entry.id,title:'Worker '+(entry.index+1)+': '+(entry.event.title||'Approval')});
  }
  async function runDelegatedWorker(parent,slot,task,worktree,index,signal,mode){
    const coding=mode==='coding';
    const fake={id:worktree.id,projectId:coding?parent.projectId:null,connectionId:slot.connectionId,model:slot.model,mode:coding?parent.mode:'chat',thinking:'off',_worker:true,_cwd:coding?worktree.path:path.join(dataDir,'workers','question-workspace')};
    const worker=await runner(fake);let failure=null,finished=false;
    let completedTokens=0,currentChars=0,estimatedCompleted=false,preview='',lastProgress=0;
    const progress=(state,extra={},force=false)=>{
      const now=Date.now();if(!force&&now-lastProgress<250)return;lastProgress=now;
      broadcast(parent.id,{type:'worker_status',index,state,tokens:completedTokens+Math.ceil(currentChars/4),estimated:estimatedCompleted||currentChars>0,preview,...extra});
    };
    const settled=new Promise((resolve,reject)=>{
      worker.on('event',e=>{
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_REQUEST:')){currentChars=0;progress('processing',{processed:null,total:null},true);}
        if(e.type==='extension_ui_request'&&e.method==='notify'&&e.message?.startsWith('BOLT_PROGRESS:')){try{const p=JSON.parse(e.message.slice(14));if(p.total>0)progress('processing',{processed:p.processed||0,total:p.total});}catch{}}
        if(e.type==='message_update'){
          const a=e.assistantMessageEvent||{};
          if(['text_delta','thinking_delta','toolcall_delta'].includes(a.type)){currentChars+=String(a.delta||'').length;if(a.type==='text_delta')preview=(preview+String(a.delta||'')).slice(-300);progress(a.type==='thinking_delta'?'thinking':a.type==='toolcall_delta'?'tool arguments':'writing',{processed:null,total:null});}
        }
        if(e.type==='message_end'&&e.message?.role==='assistant'){
          const metrics=e.replyMetrics;const reported=Number(metrics?.output);
          if(Number.isFinite(reported)&&reported>0){completedTokens+=reported;estimatedCompleted||=!!metrics.estimated;}
          else if(currentChars){completedTokens+=Math.ceil(currentChars/4);estimatedCompleted=true;}
          currentChars=0;progress('working',{processed:null,total:null},true);
          if(e.message.errorMessage)failure=e.message.errorMessage;
        }
        if(e.type==='tool_execution_start')progress('tool',{tool:String(e.toolName||'tool'),processed:null,total:null},true);
        if(e.type==='tool_execution_end')progress('working',{tool:null},true);
        if(e.type==='extension_ui_request'&&['confirm','select','input','editor'].includes(e.method)){
          progress('approval',{tool:null},true);
          const queue=workerApprovals.get(parent.id)||[];queue.push({id:randomUUID(),event:e,worker,index});workerApprovals.set(parent.id,queue);nextWorkerApproval(parent.id);
        }
        if(e.type==='agent_settled'){finished=true;resolve();}
      });
      worker.on('closed',message=>{if(!finished)reject(new Error(message));});
    });settled.catch(()=>{});
    const abort=()=>{if(!worker.closed)worker.command('abort',{},60000).catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
    try{
      if(signal?.aborted)throw new Error('Worker cancelled.');
      const model=worker.models.find(m=>m.id===slot.model);if(!model)throw new Error('Worker model is no longer available.');
      await worker.command('set_model',{provider:model.provider,modelId:model.id});
      const levels=await worker.command('get_available_thinking_levels');if(levels.levels.includes('off'))await worker.command('set_thinking_level',{level:'off'});
      worker.busy=true;
      await worker.command('prompt',{message:(coding?'Work independently on this assigned task in your current Git worktree. Do not modify files outside it. Do not commit or merge. Summarize changes and checks.':'Answer this assigned question independently using the supplied information. You have no file, browser, or web tools; state any limits.')+'\n\n'+task});
      await Promise.race([settled,new Promise((_,reject)=>{if(signal?.aborted)reject(new Error('Worker cancelled.'));else signal?.addEventListener('abort',()=>reject(new Error('Worker cancelled.')),{once:true});})]);
      if(failure)throw new Error(failure);
      const result=await worker.command('get_messages');const reply=result.messages.findLast(m=>m.role==='assistant');
      return (Array.isArray(reply?.content)?reply.content.filter(c=>c.type==='text').map(c=>c.text).join('\n'):String(reply?.content||'')).slice(0,12000);
    }finally{
      signal?.removeEventListener('abort',abort);worker.close();runners.delete(fake.id);
      const queue=workerApprovals.get(parent.id)||[];const wasFirst=queue[0]?.worker===worker;const remaining=queue.filter(x=>x.worker!==worker);workerApprovals.set(parent.id,remaining);if(wasFirst){broadcast(parent.id,{type:'approval_resolved'});nextWorkerApproval(parent.id);}
    }
  }
  app.use('/api',(req,res,next)=>req.headers['x-bolt-token']===token?next():res.status(403).json({error:'Unauthorized'}));
  hosted?.mount(app,{chatCwd,findChat:id=>meta.chats.find(c=>c.id===id)});
  app.use(express.json({limit:'20mb'}));
  app.post('/internal/chats/:id/delegate',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id),rpc=runners.get(req.params.id);
    if(req.headers.origin||!chat||!rpc?.busy||!rpc.delegateKey||req.headers['x-bolt-worker-key']!==rpc.delegateKey)return res.status(403).json({error:'Worker delegation is disabled for this chat.'});
    const mode=req.body.mode??'questions';
    if(!['questions','coding'].includes(mode))return res.status(400).json({error:'Choose questions or coding for the worker tasks.'});
    if(mode==='coding'&&!['ask','bypass'].includes(chat.mode))return res.status(403).json({error:'Coding workers require Ask before changes or Bypass mode.'});
    if(mode==='coding'&&!chat.projectId)return res.status(400).json({error:'Add this chat to a Git project before using coding workers.'});
    if(rpc.workersRunning)return res.status(409).json({error:'Worker tasks are already running in this chat.'});
    rpc.workersRunning=true;
    const controller=new AbortController();res.once('close',()=>controller.abort());
    const slots=(chat.workerSlots||[]).map((slot,slotIndex)=>({...slot,slotIndex})).filter(slot=>slot.enabled!==false);
    broadcast(chat.id,{type:'worker_batch'});
    try{const result=await delegateTasks({cwd:chatCwd(chat),worktreeRoot:path.join(dataDir,'workers','worktrees'),slots,tasks:req.body.tasks,mode,signal:controller.signal,
      onStatus:event=>broadcast(chat.id,{type:'worker_status',...event,index:slots[event.index]?.slotIndex??event.index}),runWorker:args=>runDelegatedWorker(chat,args.slot,args.task,args.worktree,args.slot.slotIndex,args.signal,args.mode)});
    for(const entry of result)entry.index=slots[entry.index].slotIndex;
    const dir=path.join(dataDir,'workers','results');await fs.mkdir(dir,{recursive:true});
    const file=path.join(dir,chat.id+'.json');let previous=[];try{previous=JSON.parse(await fs.readFile(file,'utf8'));}catch{}
    previous.push({at:new Date().toISOString(),results:result});await fs.writeFile(file,JSON.stringify(previous.slice(-30)));
    broadcast(chat.id,{type:'workers_results'});
    if(!res.destroyed)res.json({results:result.map(r=>r.changes?{...r,changes:{...r.changes,status:r.changes.status.slice(0,4000),diff:r.changes.diff.slice(0,8000),newFiles:r.changes.newFiles.slice(0,50).map(f=>({path:f.path,note:f.note||'Read this file in the worktree to review it.'})),truncated:r.changes.truncated||r.changes.diff.length>8000||r.changes.status.length>4000||r.changes.newFiles.length>50}}:r),instructions:mode==='coding'?'Review each worktree and report findings. Do not merge or apply changes without the user’s review.':'Compare the workers’ answers and give the user your own assessment.'});
    }finally{rpc.workersRunning=false;}
  });
  app.post('/internal/chats/:id/web',async(req,res)=>{
    const chat=meta.chats.find(item=>item.id===req.params.id);
    const rpc=runners.get(req.params.id);
    const kind=String(req.body.kind||'');
    const localBrowser=kind.startsWith('browser-')&&!!tools?.browser&&chat?.mode!=='chat';
    if(req.headers.origin||!tools?.webTools||(!chat?.webEnabled&&!localBrowser)||!rpc?.busy||!rpc.webKey||req.headers['x-bolt-web-key']!==rpc.webKey){
      return res.status(403).json({error:'Web access is disabled for this chat.'});
    }
    if(rpc.webPending>=4)return res.status(429).json({error:'Wait for the other web requests to finish.'});
    const cancel=new AbortController();
    res.once('close',()=>cancel.abort());
    rpc.webPending++;
    try{
      const kind=String(req.body.kind||'');
      const signal=AbortSignal.any([cancel.signal,AbortSignal.timeout(kind.startsWith('browser-')?45000:15000)]);
      const result=kind.startsWith('browser-')
        ?await (tools.browser?tools.browser.agent(kind,req.body.input||{},signal,{allowFiles:chat.mode!=='chat',allowWeb:chat.webEnabled===true}):Promise.reject(new Error('The JoltDesk browser is available in the desktop app.')))
        :await tools.webTools(kind,req.body.input||{},signal);
      if(!res.destroyed)res.json(result);
    }finally{rpc.webPending--;}
  });
  app.get('/bootstrap.js',(_req,res)=>res.type('js').send(`window.BOLT_TOKEN=${JSON.stringify(token)};`));
  app.get('/api/chats/:id/workers',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)return res.status(404).json({error:'Chat not found'});
    try{res.json(JSON.parse(await fs.readFile(path.join(dataDir,'workers','results',chat.id+'.json'),'utf8')));}catch(e){if(e.code==='ENOENT')res.json([]);else throw e;}
  });
  app.get('/api/config',(_req,res)=>res.json(config()));
  app.get('/api/connections/status',async(_req,res)=>{await Promise.all(meta.connections.map(checkEndpoint));res.json({statuses:Object.fromEntries(meta.connections.map(c=>[c.id,endpointStatuses.get(c.id)||{state:'saved'}]))});});
  app.post('/api/model',async(req,res)=>{if(!models.some(m=>m.id===req.body.modelId))throw new Error('Choose an available model.');meta.preferredModels={...meta.preferredModels,[credentialId(connection)]:req.body.modelId};await save();res.json({modelId:req.body.modelId});});
  app.get('/api/engine',(_req,res)=>res.json(engine?.status()||null));
  app.post('/api/engine/check',async(_req,res)=>{if(!engine)throw new Error('No bundled engine is available in this source checkout. Run npm run bundle:engine.');res.json(await engine.check());});
  app.post('/api/engine/automatic',async(req,res)=>{if(!engine)throw new Error('No bundled engine is available.');res.json(await engine.setAutomatic(req.body.enabled));});
  app.post('/api/engine/install',async(_req,res)=>{
    if(!engine)throw new Error('No bundled engine is available.');
    if(meta.binary)throw new Error('Select the bundled engine before installing managed updates.');
    if(starting.size||[...runners.values()].some(r=>r.busy))throw new Error('Finish or stop your active chats before updating.');
    const result=await engine.install();
    for(const rpc of runners.values())rpc.close();runners.clear();
    models=[];
    if(connected){try{const result=await connectionModels(connection,key);models=result.models;connectionNote=result.note;rememberProfile();await save();}catch(e){connectionError=e.message;}}
    for(const id of subscribers.keys())broadcast(id,{type:'engine_updated',engine:result,models});
    res.json(config());
  });
  app.post('/api/connect',async(req,res)=>{
    await changeConnection(async()=>{
    const target=req.body.provider==='local'?{provider:'local',baseUrl:normalizeBaseUrl(req.body.baseUrl),profile:req.body.profile==='generic'?'generic':'llamacpp',
      contextWindow:optionalInteger(req.body.contextWindow==='auto'?null:req.body.contextWindow,'Context window',256),maxTokens:req.body.maxTokens==='auto'||req.body.maxTokens==null||req.body.maxTokens===''?'auto':optionalInteger(req.body.maxTokens,'Max output tokens'),thinking:['on','off'].includes(req.body.thinking)?req.body.thinking:'auto',thinkingTokenBudget:optionalInteger(req.body.thinkingTokenBudget,'Thinking token budget',0),autoConnect:true}:{...OPENAI_CONNECTION};
    const existing=req.body.connectionId?meta.connections.find(c=>c.id===req.body.connectionId):meta.connections.find(c=>credentialId(c)===credentialId(target));
    if(req.body.connectionId&&!existing)throw new Error('Saved connection not found. Add it as a new API.');
    if(existing&&credentialId(existing)!==credentialId(target))throw new Error('Use Add API for a different URL so the saved endpoint is preserved.');
    target.id=existing?.id||randomUUID();target.revision=(existing?.revision||0)+1;target.name=String(req.body.name||existing?.name||connectionName(target)).trim();if(!target.name||target.name.length>80)throw new Error('Enter a connection name between 1 and 80 characters.');
    const supplied=typeof req.body.key==='string'?req.body.key.trim():'';
    const candidate=supplied||(req.body.forgetKey?'':sessionKeys[credentialId(target)]||'');
    const result=await connectionModels(target,candidate);
    if(!result.models.length)throw new Error('No compatible chat models found. Update Pi-Bolt and reconnect.');
    models=result.models;connectionNote=result.note;connectionError=null;key=candidate;connection=target;connected=true;rememberProfile();
    sessionKeys[credentialId(target)]=candidate;
    if(req.body.remember&&vault&&candidate){secrets[credentialId(target)]=candidate;await vault.set(JSON.stringify({version:2,keys:secrets}));}
    else if(req.body.forgetKey){delete secrets[credentialId(target)];await vault?.set(JSON.stringify({version:2,keys:secrets}));}
    await save();});
    res.json(config());
  });
  app.post('/api/connections/:id/activate',async(req,res)=>{const profile=meta.connections.find(c=>c.id===req.params.id);if(!profile)return res.status(404).json({error:'Connection not found'});await changeConnection(()=>activateConnection(profile));res.json(config());});
  app.post('/api/connections/:id/settings',async(req,res)=>{await changeConnection(async()=>{
    const profile=meta.connections.find(c=>c.id===req.params.id);if(!profile)throw new Error('Saved connection not found.');
    const baseUrl=profile.provider==='local'?normalizeBaseUrl(req.body.baseUrl||profile.baseUrl):profile.baseUrl;
    if(baseUrl!==profile.baseUrl||(req.body.provider&&req.body.provider!==profile.provider))throw new Error('Use Add API for a different endpoint so the saved API is preserved.');
    const name=String(req.body.name||profile.name).trim();if(!name||name.length>80)throw new Error('Enter a connection name between 1 and 80 characters.');
    const target={...profile,name,revision:(profile.revision||0)+1};delete target.models;
    if(profile.provider==='local'){target.profile=req.body.profile==='generic'?'generic':'llamacpp';target.contextWindow=optionalInteger(req.body.contextWindow==='auto'?null:req.body.contextWindow,'Context window',256);target.maxTokens=req.body.maxTokens==='auto'||req.body.maxTokens==null||req.body.maxTokens===''?'auto':optionalInteger(req.body.maxTokens,'Max output tokens');target.thinking=['on','off'].includes(req.body.thinking)?req.body.thinking:'auto';target.thinkingTokenBudget=optionalInteger(req.body.thinkingTokenBudget,'Thinking token budget',0);}
    const scope=credentialId(target),candidate=(typeof req.body.key==='string'?req.body.key.trim():'')||sessionKeys[scope]||'';
    const result=await connectionModels(target,candidate);if(!result.models.length)throw new Error('No compatible models found.');
    if(req.body.remember&&vault&&candidate){const next={...secrets,[scope]:candidate};await vault.set(JSON.stringify({version:2,keys:next}));secrets=next;}
    sessionKeys[scope]=candidate;Object.assign(profile,target,{models:result.models});endpointStatuses.set(profile.id,{state:'connected',checkedAt:Date.now()});
    if(connection.id===profile.id){connection=target;models=result.models;key=candidate;connectionNote=result.note;connectionError=null;connected=true;rememberProfile();}
    await save();
  });res.json(config());});
  app.patch('/api/connections/:id',async(req,res)=>{const profile=meta.connections.find(c=>c.id===req.params.id);if(!profile)return res.status(404).json({error:'Connection not found'});const name=String(req.body.name||'').trim();if(!name||name.length>80)throw new Error('Enter a connection name between 1 and 80 characters.');profile.name=name;if(connection.id===profile.id){connection.name=name;meta.connection=connection;}await save();res.json(config());});
  app.delete('/api/connections/:id',async(req,res)=>{const profile=meta.connections.find(c=>c.id===req.params.id);if(!profile)return res.status(404).json({error:'Connection not found'});await changeConnection(async()=>{
    if([...runners.values()].some(r=>r.boundConnection?.id===profile.id&&r.busy))throw new Error('This API has a running chat. Stop that reply before removing the API.');
    if([...starting.keys()].some(id=>meta.chats.find(c=>c.id===id)?.connectionId===profile.id))throw new Error('A chat is opening on this API. Try removing it again in a moment.');
    const scope=credentialId(profile);meta.connections=meta.connections.filter(c=>c.id!==profile.id);delete secrets[scope];delete sessionKeys[scope];endpointStatuses.delete(profile.id);
    for(const [id,rpc] of runners)if(rpc.boundConnection?.id===profile.id){rpc.close();runners.delete(id);}
    if(connection.id===profile.id){key='';models=[];connected=false;connection={...OPENAI_CONNECTION,autoConnect:false};meta.connection=connection;connectionError=null;}
    if(Object.keys(secrets).length)await vault?.set(JSON.stringify({version:2,keys:secrets}));else await vault?.clear();await save();});res.json(config());});
  app.post('/api/disconnect',async(_req,res)=>{await changeConnection(async()=>{const id=connection.id;if([...runners.values()].some(r=>r.boundConnection?.id===id&&r.busy))throw new Error('Stop this API’s running replies before disconnecting it.');if([...starting.keys()].some(chatId=>meta.chats.find(c=>c.id===chatId)?.connectionId===id))throw new Error('Wait for this API’s chat to finish opening.');for(const [chatId,rpc] of runners)if(rpc.boundConnection?.id===id){rpc.close();runners.delete(chatId);}key='';models=[];connected=false;connection={...connection,revision:(connection.revision||0)+1,autoConnect:false};meta.connection=connection;const profile=meta.connections.find(c=>c.id===id);if(profile){profile.revision=connection.revision;profile.autoConnect=false;}delete secrets[credentialId(connection)];delete sessionKeys[credentialId(connection)];endpointStatuses.delete(id);await save();if(Object.keys(secrets).length)await vault?.set(JSON.stringify({version:2,keys:secrets}));else await vault?.clear();});res.json(config());});
  app.post('/api/binary',async(req,res)=>{if(hosted)throw new Error('The engine is part of the server image and cannot be changed here.');if(engine?.state.installing||starting.size||[...runners.values()].some(r=>r.busy))throw new Error('Wait until the engine is idle before changing it.');meta.binary=String(req.body.path||'');for(const rpc of runners.values())rpc.close();runners.clear();await save();res.json(config());});
  app.post('/api/pick-folder',async(_req,res)=>{if(!native)throw new Error('Folder picker is available in the desktop app. Enter a folder path in the browser.');res.json({path:await native.pickFolder()});});
  app.post('/api/projects',async(req,res)=>{
    const folder=hosted?await hosted.projectPath(req.body.path||workspaceDir):path.resolve(req.body.path||workspaceDir);
    if(!(await fs.stat(folder)).isDirectory())throw new Error('Choose an existing project folder.');
    const project={id:randomUUID(),name:String(req.body.name||path.basename(folder)).slice(0,80),path:folder};
    meta.projects.push(project);await save();res.json(project);
  });
  app.post('/api/chats',async(req,res)=>{const preferred=req.body.model||meta.preferredModels?.[credentialId(connection)];const chat={id:randomUUID(),title:'New conversation',projectId:req.body.projectId||null,mode:'chat',webEnabled:!!tools?.webTools&&req.body.webEnabled===true,connectionId:connection.id,model:models.find(m=>m.id===preferred)?.id||models[0]?.id,createdAt:Date.now()};meta.chats.unshift(chat);await save();res.json(chat);});
  app.patch('/api/chats/:id',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)return res.status(404).json({error:'Chat not found'});
    const rpc=starting.has(chat.id)?await starting.get(chat.id):runners.get(chat.id);if(rpc?.busy&&Object.keys(req.body).some(k=>!['mode','title'].includes(k)))throw new Error('Stop the active response before changing model or thinking settings.');
    if(req.body.title!==undefined){req.body.title=String(req.body.title).trim();if(!req.body.title||req.body.title.length>100)return res.status(400).json({error:'Enter a chat name between 1 and 100 characters.'});}
    if(rpc?.workersRunning&&req.body.mode!==undefined)throw new Error('Wait for the workers to finish or stop the response before changing permissions.');
    if(req.body.mode&&!['chat','read','ask','bypass'].includes(req.body.mode))throw new Error('Invalid permission mode');
    if(req.body.mode&&rpc){
      const wasBusy=rpc.busy;await rpc.command('prompt',{message:`/bolt-permissions ${req.body.mode}${wasBusy?' continue':''}`});
      if(rpc.capabilities?.mode!==req.body.mode)throw new Error('The engine did not confirm the permission change.');
      if(rpc.pendingApproval){rpc.send({type:'extension_ui_response',id:rpc.pendingApproval,confirmed:req.body.mode==='bypass',cancelled:req.body.mode!=='bypass'});rpc.pendingApproval=null;broadcast(chat.id,{type:'approval_resolved'});}
      broadcast(chat.id,{type:'permission_changed',mode:req.body.mode,tools:rpc.capabilities.tools});
    }
    if(req.body.connectionId!==undefined&&!meta.connections.some(c=>c.id===req.body.connectionId))throw new Error('Select a saved API connection.');
    const targetModels=meta.connections.find(c=>c.id===(req.body.connectionId||chat.connectionId))?.models||models;
    if(req.body.model&&targetModels.length&&!targetModels.some(m=>m.id===req.body.model))throw new Error('Choose an available model from this API.');
    for(const k of ['title','model','mode','thinking','connectionId'])if(req.body[k]!==undefined)chat[k]=String(req.body[k]);
    if(req.body.workerSlots!==undefined){
      if(!Array.isArray(req.body.workerSlots)||req.body.workerSlots.length>3)throw new Error('Choose up to three workers.');
      for(const slot of req.body.workerSlots){if(slot?.enabled!==undefined&&typeof slot.enabled!=='boolean')throw new Error('Worker enabled state must be true or false.');const profile=slot&&typeof slot==='object'?meta.connections.find(c=>c.id===slot.connectionId):null;if(!profile?.models?.some(m=>m.id===slot.model))throw new Error('Choose a saved connection and model for each worker.');}
      chat.workerSlots=req.body.workerSlots.map(slot=>({connectionId:slot.connectionId,model:slot.model,enabled:slot.enabled!==false}));
    }
    if(req.body.webEnabled!==undefined)chat.webEnabled=!!tools?.webTools&&req.body.webEnabled===true;
    if(req.body.mcpServers!==undefined){
      if(!Array.isArray(req.body.mcpServers)||req.body.mcpServers.some(name=>!(meta.mcpServers||[]).some(s=>s.name===name)))throw new Error('Choose MCP servers that are set up in Settings.');
      chat.mcpServers=[...new Set(req.body.mcpServers)].sort();
    }
    await save();res.json(chat);
  });
  // Whether a chat can be deleted now, or the reason it cannot.
  const deleteBlocker=chat=>starting.has(chat.id)?'This chat is still opening. Try deleting it again in a moment.':runners.get(chat.id)?.busy?'Stop this chat’s response before deleting it.':null;
  // Deletes a chat from JoltDesk and archives its files under <data>/trash.
  async function archiveChat(chat){
    // Keep a tombstone so recovery and older workspace copies cannot restore a deleted chat.
    meta.deletedChatIds=[...new Set([...(meta.deletedChatIds||[]),chat.id])];await save();
    const rpc=runners.get(chat.id);
    if(rpc&&!rpc.closed){const exited=new Promise(resolve=>rpc.child.once('exit',resolve));rpc.close();await exited;}
    runners.delete(chat.id);
    for(const socket of subscribers.get(chat.id)||[])socket.close();subscribers.delete(chat.id);
    // Archive files rather than permanently removing conversation contents.
    const trash=path.join(dataDir,'trash',chat.id);await fs.mkdir(trash,{recursive:true});
    for(const file of await fs.readdir(sessionDir))if(file.endsWith('_'+chat.id+'.jsonl'))await fs.rename(path.join(sessionDir,file),path.join(trash,file));
    await metricWrites.get(chat.id)?.catch(()=>{});
    await fs.rename(path.join(metricsDir,chat.id+'.json'),path.join(trash,'reply-metrics.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
    terminals.close(chat.id);
    await checkpoints.remove(chat.id,trash);
    await fs.rename(path.join(dataDir,'workers','results',chat.id+'.json'),path.join(trash,'worker-results.json')).catch(e=>{if(e.code!=='ENOENT')throw e;});
    await archiveAttachments(chatCwd(chat),chat.id,trash);
    metricCache.delete(chat.id);
  }
  app.delete('/api/chats/:id',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)return res.status(404).json({error:'Chat not found'});
    const blocker=deleteBlocker(chat);if(blocker)return res.status(409).json({error:blocker});
    await archiveChat(chat);queue.forget(chat.id);res.json({deleted:true});
  });
  // Removes a project and its chats from JoltDesk. The project folder is not touched.
  app.delete('/api/projects/:id',async(req,res)=>{
    const project=meta.projects.find(p=>p.id===req.params.id);if(!project)return res.status(404).json({error:'Project not found'});
    const chats=meta.chats.filter(c=>c.projectId===project.id);
    if(chats.some(c=>deleteBlocker(c)))return res.status(409).json({error:'Stop this project’s running responses before removing it.'});
    for(const chat of chats){await archiveChat(chat);queue.forget(chat.id);}
    meta.projects=meta.projects.filter(p=>p.id!==project.id);await save();
    res.json({deleted:true,chats:chats.map(c=>c.id)});
  });
  // Reads a chat's conversation from its session file, following the latest branch.
  // Used when the chat's engine cannot start, for example because its API is offline.
  async function savedMessages(chatId){
    const file=(await fs.readdir(sessionDir)).find(name=>name.endsWith('_'+chatId+'.jsonl'));
    if(!file)return [];
    const rows=(await fs.readFile(path.join(sessionDir,file),'utf8')).split('\n').filter(Boolean).flatMap(line=>{try{return [JSON.parse(line)];}catch{return [];}});
    const byId=new Map(rows.filter(r=>r.id).map(r=>[r.id,r]));
    const branch=[];
    for(let row=rows.findLast(r=>r.id);row;row=row.parentId?byId.get(row.parentId):null)branch.push(row);
    return branch.reverse().filter(r=>r.type==='message'&&['user','assistant','toolResult'].includes(r.message?.role)).map(r=>r.message);
  }
  app.get('/api/chats/:id/history',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)return res.status(404).json({error:'Chat not found'});
    let rpc;
    try{rpc=await runner(chat);}
    catch(error){
      const profile=meta.connections.find(c=>c.id===chat.connectionId);
      return res.json({messages:await savedMessages(chat.id),stats:{},state:null,busy:false,sequence:0,live:null,approval:null,replyMetrics:await replyMetrics(chat.id),offline:{kind:'engine',api:profile?.name||'This chat’s API',message:error.message}});
    }const [messages,stats,state]=await Promise.all([rpc.command('get_messages'),sessionStats(rpc),rpc.command('get_state')]);
    const metrics=await replyMetrics(chat.id),live=rpc.viewState?.streaming,compaction=rpc.viewState?.compaction;
    res.json({messages:messages.messages,stats,state,busy:rpc.busy&&!rpc.compacting,compaction:compaction?.active?{...compaction,elapsedMs:performance.now()-compaction.startedAt}:null,sequence:rpc.eventSeq,live:live?{...live,elapsedMs:performance.now()-live.startedAt,turnElapsedMs:rpc.turnStarted==null?null:performance.now()-rpc.turnStarted,firstDeltaMs:rpc.firstDelta,thinkingDurationMs:rpc.thinkingMs+(rpc.thinkingStart!==null?performance.now()-rpc.thinkingStart:0)}:null,waiting:queue.view(chat.id),approval:rpc.viewState?.approval,workerProgress:rpc.viewState?.workerProgress||{},capabilities:rpc.capabilities,replyMetrics:metrics});
  });
  // A picture or song the chat's own server made. The page cannot load other addresses, so it comes through here.
  const serverMedia=(load,type)=>async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)return res.status(404).json({error:'Chat not found'});
    const profile=chat.connectionId?meta.connections.find(c=>c.id===chat.connectionId):connection;
    if(!profile)return res.status(404).json({error:'This chat’s API was removed.'});
    const cancel=new AbortController();res.once('close',()=>cancel.abort());
    try{const data=await load(profile,req.params.media,{signal:cancel.signal});if(!res.destroyed)res.set('Cache-Control','no-store').type(type).send(data);}
    catch(error){if(!res.destroyed)res.status(error.status||502).json({error:error.message});}
  };
  app.get('/api/chats/:id/pictures/:media',serverMedia(fetchPicture,'image/png'));
  app.get('/api/chats/:id/songs/:media',serverMedia(fetchSong,'audio/mpeg'));
  const checkpointChat=req=>{const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');return chat;};
  app.get('/api/chats/:id/checkpoints',async(req,res)=>{checkpointChat(req);res.json({turns:await checkpoints.list(req.params.id)});});
  app.get('/api/chats/:id/checkpoints/:turn/file',async(req,res)=>{checkpointChat(req);res.json(await checkpoints.file(req.params.id,req.params.turn,String(req.query.path||'')));});
  app.post('/api/chats/:id/checkpoints/:turn/restore',async(req,res)=>{
    const chat=checkpointChat(req);
    if(runners.get(chat.id)?.busy||starting.has(chat.id))throw new Error('Wait for the response to finish before undoing changes.');
    const result=await checkpoints.restore(chat.id,req.params.turn,{file:typeof req.body.path==='string'?req.body.path:undefined,force:req.body.force===true});
    if(result.restored.length){
      const previous=restoreNotes.get(chat.id);
      restoreNotes.set(chat.id,(previous?previous+' ':'')+'The user undid earlier agent edits and restored these files to their previous contents: '+result.restored.join(', ')+'. Read these files again before changing them.');
      broadcast(chat.id,{type:'checkpoints_changed'});
    }
    res.json(result);
  });
  // Git tab. Commits wait for the chat's agent so they never capture half-written files.
  const gitChat=req=>{const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');return chat;};
  app.get('/api/chats/:id/git',async(req,res)=>res.json(await gitOps.status(chatCwd(gitChat(req)))));
  app.get('/api/chats/:id/git/file',async(req,res)=>res.json(await gitOps.fileChange(chatCwd(gitChat(req)),String(req.query.path||''))));
  app.post('/api/chats/:id/git/commit',async(req,res)=>{
    const chat=gitChat(req);
    if(runners.get(chat.id)?.busy||starting.has(chat.id))throw new Error('Wait for the response to finish before committing.');
    res.json(await gitOps.commit(chatCwd(chat),{message:req.body.message,paths:req.body.paths}));
  });
  app.post('/api/chats/:id/git/push',async(req,res)=>res.json(await gitOps.push(chatCwd(gitChat(req)))));
  app.post('/api/chats/:id/git/message',async(req,res)=>{
    const chat=gitChat(req);
    const summary=await gitOps.changeSummary(chatCwd(chat),req.body.paths);
    const prompt=[
      'Write a Git commit message for these changes. Reply with only the message: a summary line in the imperative mood under 72 characters, then, only if useful, a blank line and a short body wrapped at 72 characters. No quotes, Markdown fences or commentary.',
      '','Branch: '+summary.branch,'Files:',...summary.files,'','Changes:',summary.diff
    ].join('\n');
    res.json({message:await oneShot(chat,prompt)});
  });
  // Runs one tool-free prompt on the chat's model in a separate engine process,
  // so nothing is added to the conversation.
  async function oneShot(chat,prompt){
    const rpc=await runner(chat);
    const model=rpc.models.find(m=>m.id===chat.model)||rpc.models[0];
    if(!model)throw new Error('Connect a model first.');
    const sessions=path.join(dataDir,'one-shot');await fs.mkdir(sessions,{recursive:true});
    const sessionId='one-shot-'+randomUUID();
    const temp=new Rpc({binary:selectedBinary(),cwd:chatCwd(chat),agentDir:path.join(dataDir,'runners',chat.id,'agent'),sessionDir:sessions,sessionId,key:rpc.keySnapshot,mode:'chat',autoOutput:rpc.boundConnection.provider==='local'&&rpc.boundConnection.maxTokens==='auto'&&!usesDefaultOutputCap(meta.connections.find(c=>c.id===rpc.boundConnection?.id))});
    let timer;
    try{
      let failure=null;
      const settled=new Promise((resolve,reject)=>{
        temp.on('event',e=>{
          if(e.type==='message_end'&&e.message?.role==='assistant'&&e.message.errorMessage)failure=e.message.errorMessage;
          if(e.type==='agent_settled')resolve();
        });
        temp.on('closed',message=>reject(new Error(message)));
      });
      settled.catch(()=>{});
      await temp.command('get_state');
      await temp.command('set_model',{provider:model.provider,modelId:model.id});
      const levels=await temp.command('get_available_thinking_levels').catch(()=>({levels:[]}));
      const level=['off','minimal','low'].find(l=>levels.levels?.includes(l));
      if(level)await temp.command('set_thinking_level',{level}).catch(()=>{});
      await temp.command('prompt',{message:prompt});
      await Promise.race([settled,new Promise((_,reject)=>{timer=setTimeout(()=>reject(new Error('The model took too long to answer.')),180000);})]);
      if(failure)throw new Error(failure);
      const {messages}=await temp.command('get_messages');
      const reply=messages.findLast(m=>m.role==='assistant');
      const raw=Array.isArray(reply?.content)?reply.content.filter(c=>c.type==='text').map(c=>c.text).join(''):String(reply?.content||'');
      const text=raw.replace(/<think>[\s\S]*?<\/think>/g,'').trim().replace(/^```[\w-]*\n?/,'').replace(/\n?```$/,'').trim();
      if(!text)throw new Error('The model did not return a message.');
      return text;
    }finally{
      clearTimeout(timer);
      temp.close();
      for(const file of await fs.readdir(sessions).catch(()=>[]))if(file.includes(sessionId))await fs.rm(path.join(sessions,file),{force:true}).catch(()=>{});
    }
  }
  // Instruction files. Pi-Bolt reads AGENTS.md (or CLAUDE.md when a folder has no
  // AGENTS.md) from the agent folder and from every folder down to the chat's
  // folder. Personal instructions live in each chat's agent folder.
  const INSTRUCTIONS_TEMPLATE='# Project instructions\n\nJoltDesk\'s agent, and other coding agents, read this file in every chat for this folder.\n\n## About this project\n\n## Commands\n\n## Conventions\n';
  async function instructionFiles(chat){
    const cwd=chatCwd(chat),files=[];
    if(String(meta.instructions||'').trim())files.push({kind:'personal',name:'Personal instructions',path:null});
    const folders=[];
    for(let dir=path.resolve(cwd);;dir=path.dirname(dir)){folders.unshift(dir);if(path.dirname(dir)===dir)break;}
    for(const dir of folders){
      for(const name of ['AGENTS.md','CLAUDE.md']){
        const file=path.join(dir,name);
        const stat=await fs.stat(file).catch(()=>null);
        if(stat?.isFile()){files.push({kind:dir===path.resolve(cwd)?'project':'parent',name,path:file,folder:dir});break;}
      }
    }
    const own=files.some(f=>f.kind==='project');
    return {cwd,files,canCreate:!own&&!!(await fs.stat(cwd).catch(()=>null))?.isDirectory()};
  }
  app.post('/api/instructions',async(req,res)=>{
    const text=String(req.body.text||'');
    if(text.length>20000)throw new Error('Keep personal instructions under 20,000 characters.');
    meta.instructions=text;meta.instructionsRevision=(meta.instructionsRevision||0)+1;await save();
    // Each chat restarts its engine before its next message so the engine reads the new file.
    res.json(config());
  });
  app.get('/api/chats/:id/instructions',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');
    res.json(await instructionFiles(chat));
  });
  app.post('/api/chats/:id/instructions/open',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');
    if(!native?.fileAction)throw new Error('Opening files is available in the desktop app.');
    const {files}=await instructionFiles(chat);
    const file=files.find(f=>f.path&&f.path===req.body.path);
    if(!file)throw new Error('This instruction file is not available.');
    await native.fileAction(req.body.action==='reveal'?'reveal':'open',file.path);
    res.json({ok:true});
  });
  app.post('/api/chats/:id/instructions/create',async(req,res)=>{
    const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');
    const info=await instructionFiles(chat);
    if(!info.canCreate)throw new Error('This folder already has an instruction file.');
    const file=path.join(info.cwd,'AGENTS.md');
    await fs.writeFile(file,INSTRUCTIONS_TEMPLATE,{flag:'wx'});
    if(native?.fileAction)await native.fileAction('open',file).catch(()=>{});
    res.json(await instructionFiles(chat));
  });
  // Terminal tab.
  const terminalChat=req=>{const chat=meta.chats.find(c=>c.id===req.params.id);if(!chat)throw new Error('Chat not found');return chat;};
  app.get('/api/chats/:id/terminal',async(req,res)=>{const chat=terminalChat(req);res.json(terminals.state(chat.id,chatCwd(chat)));});
  app.post('/api/chats/:id/terminal/run',async(req,res)=>{const chat=terminalChat(req);res.json(await terminals.run(chat.id,chatCwd(chat),req.body.command));});
  app.post('/api/chats/:id/terminal/clear',async(req,res)=>{terminals.clear(terminalChat(req).id);res.json({ok:true});});
  app.post('/api/chats/:id/terminal/:entry/input',async(req,res)=>{terminals.input(terminalChat(req).id,req.params.entry,req.body.text??'');res.json({ok:true});});
  app.post('/api/chats/:id/terminal/:entry/stop',async(req,res)=>{terminals.stop(terminalChat(req).id,req.params.entry);res.json({ok:true});});
  // MCP servers. Settings holds the list; each chat turns on the ones it needs.
  const mcpDir=path.join(dataDir,'mcp');
  // Changes when a server this chat uses is edited, so its engine restarts before the next request.
  function chatMcpKey(chat){
    const names=chat.mcpServers||[];
    return names.length?JSON.stringify((meta.mcpServers||[]).filter(s=>names.includes(s.name)).map(({name,command,args,env,selected})=>({name,command,args,env,selected}))):'';
  }
  const mcpServer=name=>{const server=(meta.mcpServers||[]).find(s=>s.name===name);if(!server)throw new Error('This MCP server is not set up.');return server;};
  app.get('/api/mcp',(_req,res)=>res.json({
    servers:meta.mcpServers||[],
    presets:Object.entries(MCP_PRESETS).map(([id,p])=>({id,label:p.label,needs:p.needs,needsPath:!!p.pathEnv}))
  }));
  // Saves a server only after it starts and lists its tools.
  app.post('/api/mcp',async(req,res)=>{
    const name=req.body.preset||String(req.body.name||'').trim();
    const server=await makeServer(req.body,(meta.mcpServers||[]).find(s=>s.name===name));
    server.tools=await inspectServer(launchSpec(server,{safeCwd:mcpDir,chatCwd:mcpDir}));
    const servers=meta.mcpServers||=[],index=servers.findIndex(s=>s.name===server.name);
    if(index>=0)servers[index]=server;else servers.push(server);
    await save();res.json(server);
  });
  app.post('/api/mcp/tools',async(req,res)=>{
    const server=mcpServer(req.body.name);
    if(!Array.isArray(req.body.selected))throw new Error('Choose the tools to use.');
    server.selected=(server.tools||[]).map(t=>t.name).filter(name=>req.body.selected.includes(name));
    await save();res.json(server);
  });
  app.post('/api/mcp/remove',async(req,res)=>{
    const server=mcpServer(req.body.name);
    meta.mcpServers=meta.mcpServers.filter(s=>s!==server);
    for(const chat of meta.chats)if(chat.mcpServers)chat.mcpServers=chat.mcpServers.filter(name=>name!==server.name);
    await save();res.json({ok:true});
  });
  // Skills. Personal skills live in <data>/skills. A project's skills load only
  // after the user turns them on for that project.
  const personalSkills=path.join(dataDir,'skills');
  async function chatSkills(chat){
    const project=meta.projects.find(p=>p.id===chat?.projectId);
    return listSkills({personalDir:personalSkills,projectDir:project?.path,projectEnabled:!!project?.skillsEnabled,disabled:meta.disabledSkills||[]});
  }
  async function skillById(id,chat){
    const {skills}=await chatSkills(chat);
    const skill=skills.find(s=>s.id===id);
    if(!skill)throw new Error('This skill is not available.');
    return skill;
  }
  const skillChat=req=>req.query.chat||req.body?.chat?meta.chats.find(c=>c.id===(req.query.chat||req.body.chat)):null;
  app.get('/api/skills',async(req,res)=>{
    const chat=skillChat(req),project=meta.projects.find(p=>p.id===chat?.projectId);
    const {skills}=await chatSkills(chat);
    const projectFound=project?(await projectSkillRoots(project.path)).length>0:false;
    res.json({personalDir:personalSkills,skills,project:project?{id:project.id,name:project.name,enabled:!!project.skillsEnabled,found:projectFound}:null});
  });
  app.post('/api/skills',async(req,res)=>{
    const dir=await createSkill(personalSkills,{name:req.body.name,description:req.body.description});
    if(native?.fileAction)await native.fileAction('open',path.join(dir,'SKILL.md')).catch(()=>{});
    res.json({id:dir});
  });
  app.post('/api/skills/import',async(req,res)=>{
    let source=typeof req.body.path==='string'?req.body.path:'';
    if(!source){
      if(!native?.pickFolder)throw new Error('Enter the path of a skill folder to import.');
      source=await native.pickFolder();
      if(!source)return res.json({cancelled:true});
    }
    res.json({id:await importSkill(personalSkills,source)});
  });
  app.post('/api/skills/toggle',async(req,res)=>{
    const skill=await skillById(String(req.body.id||''),skillChat(req));
    const off=new Set(meta.disabledSkills||[]);
    if(req.body.enabled===false)off.add(skill.id);else off.delete(skill.id);
    meta.disabledSkills=[...off];await save();res.json({ok:true});
  });
  app.post('/api/skills/open',async(req,res)=>{
    if(!native?.fileAction)throw new Error('Opening files is available in the desktop app.');
    if(req.body.folder===true){await fs.mkdir(personalSkills,{recursive:true});await native.fileAction('open',personalSkills);return res.json({ok:true});}
    const skill=await skillById(String(req.body.id||''),skillChat(req));
    await native.fileAction(req.body.action==='reveal'?'reveal':'open',skill.file);
    res.json({ok:true});
  });
  app.post('/api/skills/remove',async(req,res)=>{
    const skill=await skillById(String(req.body.id||''),null);
    await removeSkill(personalSkills,skill.id,path.join(dataDir,'trash','skills'));
    meta.disabledSkills=(meta.disabledSkills||[]).filter(id=>id!==skill.id);await save();
    res.json({ok:true});
  });
  app.post('/api/projects/:id/skills',async(req,res)=>{
    const project=meta.projects.find(p=>p.id===req.params.id);if(!project)throw new Error('Project not found');
    project.skillsEnabled=req.body.enabled===true;await save();
    res.json({enabled:project.skillsEnabled});
  });
  async function inspectorFiles(chat){
    const rpc=runners.get(chat.id);
    if(!rpc)return [];
    const {messages}=await rpc.command('get_messages');
    return collectInspector(messages,rpc.viewState?.inspector).files;
  }
  async function localFile(chat,file){
    if(typeof file!=='string'||!file||file.includes('\0'))return null;
    const cwd=chatCwd(chat);
    const fullPath=path.resolve(cwd,file);
    const local=value=>process.platform!=='win32'||/^[a-z]:\\[^:]*$/i.test(value);
    if(!local(fullPath))return null;
    try{
      const target=await fs.realpath(fullPath);
      if(!local(target))return null;
      const stat=await fs.stat(target);
      return stat.isFile()?{fullPath,modifiedAt:stat.mtimeMs}:null;
    }catch{return null;}
  }
  app.get('/api/chats/:id/files',async(req,res)=>{
    const chat=meta.chats.find(item=>item.id===req.params.id);
    if(!chat)return res.status(404).json({error:'Chat not found'});
    const files=await inspectorFiles(chat);
    const entries=await Promise.all(files.map(async file=>{
      const info=file.status==='done'?await localFile(chat,file.path):null;
      return [file.path,info?.modifiedAt??null];
    }));
    res.json({modifiedAt:Object.fromEntries(entries)});
  });
  app.post('/api/chats/:id/file-action',async(req,res)=>{
    const chat=meta.chats.find(item=>item.id===req.params.id);
    if(!chat)return res.status(404).json({error:'Chat not found'});
    const {action,path:requested}=req.body;
    if(!['open','open-with','reveal'].includes(action)||!native?.fileAction)throw new Error('File actions are available in JoltDesk.');
    const files=await inspectorFiles(chat);
    if(!files.some(file=>file.path===requested&&file.status==='done'))throw new Error('This file is not available in this chat.');
    const file=await localFile(chat,requested);
    if(!file)throw new Error('This file could not be found.');
    await native.fileAction(action,file.fullPath);
    res.json({ok:true});
  });
  http.on('upgrade',(req,socket,head)=>{
    const u=new URL(req.url,'http://127.0.0.1');
    if(hosted){
      const session=u.searchParams.get('token')===token&&hosted.allowUpgrade(req);
      if(!session){socket.end('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');return;}
      wss.handleUpgrade(req,socket,head,ws=>{hosted.track(ws,session);if(u.pathname==='/browser'&&hosted.browser)hosted.browser.connect(ws);else wss.emit('connection',ws,req);});return;
    }
    if(u.searchParams.get('token')!==token||!/^127\.0\.0\.1:\d+$/.test(req.headers.host||'')||(req.headers.origin&&req.headers.origin!==`http://${req.headers.host}`)){socket.destroy();return;}
    wss.handleUpgrade(req,socket,head,ws=>wss.emit('connection',ws,req));
  });
  // Adds attachments to a message the way the engine and the model expect them.
  async function prepareMessage(chat,rpc,msg){
    const id=chat.id,model=rpc.models.find(m=>m.id===chat.model)||rpc.models[0];
    if(/^\s*\/bolt-/.test(msg.message||''))throw new Error('Use the chat controls to change tool permissions.');
    let message=String(msg.message||'');const images=[],files=[];
    for(const f of msg.files||[]){
      if(!f.name||typeof f.data!=='string')throw new Error('Invalid attachment');
      if(f.data.length>14000000)throw new Error('Attachment is too large.');
      const kind=attachmentKind(f.name,f.type);
      if(!kind)throw new Error(unsupportedAttachment(f.name));
      const image=kind==='image';
      if(image&&!model.input?.includes('image'))throw new Error('This model does not support image attachments. Choose a model that accepts images.');
      const bytes=Buffer.from(f.data,'base64');
      const text=image?null:bytes.toString('utf8');if(!image&&text.includes('\0'))throw new Error('Binary files are not supported.');
      files.push({f,name:f.name,image,text,bytes:bytes.length});
    }
    // Text that would fill the model's context is replaced by a note, before anything is saved.
    const texts=files.filter(file=>!file.image),large=[];
    if(texts.length){
      const contextWindow=model.contextWindowEstimated?null:model.contextWindow,canRead=!!rpc.capabilities?.tools?.includes('read');
      const usage=contextWindow&&canRead?(await sessionStats(rpc).catch(()=>null))?.contextUsage:null;
      const budget=attachmentBudget(contextWindow,usage?.tokens??usage?.estimatedTokens??0,canRead);
      for(const index of filesToLeaveOut(texts.map(file=>file.text),budget))large.push(texts[index]);
      if(large.length&&!canRead)throw new Error(tooLargeError(large,contextWindow,budget));
    }
    for(const file of files){
      const {f,image}=file,text=large.includes(file)?largeFileNote(file.text,file.bytes):file.text;
      const stored=await storeAttachment({cwd:chatCwd(chat),chatId:id,name:f.name,type:f.type,data:f.data,originalPath:f.path});
      const attr=value=>String(value).replace(/&/g,'&amp;').replace(/"/g,'&quot;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
      if(image)images.push({type:'image',data:f.data,mimeType:f.type});
      else message+=`\n\n<attached_file name="${attr(f.name)}" path="${attr(stored.path)}">\n${text}\n</attached_file>`;
      message+=`\n\nThis attachment is ${stored.copy?'a saved copy':'the user’s file'} at ${stored.path}. Use this exact absolute path for all file and browser tools; do not use a similarly named file in the working folder. Use browser_open to inspect it and edit for targeted changes when requested.`;
    }
    if(large.length)broadcast(id,{type:'notice',message:largeFilesNotice(large.map(file=>file.name))});
    return {message,images};
  }
  async function startPrompt(chat,msg,fromQueue){
    const id=chat.id;let rpc=await runner(chat);
    // The engine reads image support only when it starts. Finish the Studio check first,
    // so a change restarts the engine before this request instead of after it.
    if(!rpc.busy){await refreshStudioContext(chat,rpc).catch(()=>{});rpc=await runner(chat);}
    if(!rpc.models.length||(rpc.boundConnection.provider==='openai'&&!rpc.keySnapshot))throw new Error('Connect this chat’s model API in Settings first.');
    if(rpc.compacting)throw new Error('Wait for the context to finish compacting.');
    if(rpc.busy)throw new Error('A response is already running.');
    rpc.busy=true;rpc.turnStarted=performance.now();
    try{
      const webEnabled=!!rpc.webKey&&chat.webEnabled===true;
      if(!!rpc.capabilities?.webEnabled!==webEnabled){
        await rpc.command('prompt',{message:webEnabled?'/bolt-web on':'/bolt-web off'});
        if(rpc.capabilities?.webEnabled!==webEnabled)throw new Error('The engine did not confirm the web setting.');
      }
      const model=rpc.models.find(m=>m.id===chat.model)||rpc.models[0];if(!model)throw new Error('Reconnect to load models.');
      await rpc.command('set_model',{provider:model.provider,modelId:model.id});
      const levels=await rpc.command('get_available_thinking_levels');
      await rpc.command('set_thinking_level',{level:levels.levels.includes(chat.thinking)?chat.thinking:levels.levels.includes('medium')?'medium':levels.levels[0]});
      const state=await rpc.command('get_state');broadcast(id,{type:'model_state',state,levels:levels.levels});
      const {message,images}=await prepareMessage(chat,rpc,msg);
      const note=restoreNotes.get(id);
      if(note){await rpc.command('prompt',{message:'/bolt-note '+note});restoreNotes.delete(id);}
      rpc.turn=await checkpoints.begin(id,{prompt:msg.message,cwd:chatCwd(chat)});
      rpc.promptPending=true;rpc.promptFromQueue=fromQueue;
      const accepted=await rpc.command('prompt',{message,images});
      if(accepted?.disposition==='handled'){rpc.busy=false;rpc.promptPending=false;finishTurn(id,rpc);broadcast(id,{type:'agent_settled'});queue.settled(chat,true).catch(()=>{});}
      if(chat.title==='New conversation'){chat.title=String(msg.message||'Attached files').slice(0,55);await save();broadcast(id,{type:'chat_updated',chat});}
    }catch(e){rpc.busy=false;finishTurn(id,rpc);throw e;}
  }
  wss.on('connection',(ws,req)=>{
    const id=new URL(req.url,'http://127.0.0.1').searchParams.get('chat');const chat=meta.chats.find(c=>c.id===id);
    if(!chat){ws.close();return;}if(!subscribers.has(id))subscribers.set(id,new Set());subscribers.get(id).add(ws);
    ws.on('close',()=>subscribers.get(id)?.delete(ws));
    // Looking up the engine takes a varying time. Messages from one window must keep their order.
    let order=Promise.resolve();
    ws.on('message',async raw=>{try{
      const msg=JSON.parse(raw);
      let rpc;
      // Opening a chat whose API is offline should not report an error until the user sends something.
      try{const found=order.then(()=>runner(chat));order=found.catch(()=>{});rpc=await found;}catch(error){if(msg.type==='levels')return;throw error;}
      if(msg.type==='prompt'){
        await queue.prompt(chat,msg);
      }else if(msg.type==='abort'){await Promise.race([queue.stop(chat,rpc).catch(()=>{}),new Promise(resolve=>setTimeout(resolve,1500))]);await rpc.command('abort',{},60000);}
      else if(msg.type==='steer'||msg.type==='next'){
        try{if(rpc.compacting)throw new Error('Wait for the context to finish compacting.');await queue.add(chat,msg.type,msg);}
        catch(error){ws.send(JSON.stringify({type:'queue_returned',text:msg.message,files:msg.files||[],message:error.message}));}
      }
      else if(msg.type==='queue_send')await queue.send(chat,msg.id).catch(error=>ws.send(JSON.stringify({type:'notice',message:error.message})));
      else if(msg.type==='queue_remove'){
        try{const item=await queue.remove(chat,msg.id);if(msg.edit)ws.send(JSON.stringify({type:'queue_returned',text:item.text,files:item.files}));}
        catch(error){ws.send(JSON.stringify({type:'notice',message:error.message}));}
      }
      else if(msg.type==='ui_response'){const queue=workerApprovals.get(id),entry=queue?.[0];if(entry&&entry.id===msg.id){queue.shift();entry.worker.send({type:'extension_ui_response',id:entry.event.id,confirmed:msg.confirmed,value:msg.value,cancelled:msg.cancelled});broadcast(id,{type:'approval_resolved'});nextWorkerApproval(id);}else{rpc.send({type:'extension_ui_response',id:msg.id,confirmed:msg.confirmed,value:msg.value,cancelled:msg.cancelled});rpc.pendingApproval=null;broadcast(id,{type:'approval_resolved'});}}
      else if(msg.type==='levels'){
        if(rpc.busy)return;
        const selected=rpc.models.find(m=>m.id===chat.model);if(selected)await rpc.command('set_model',{provider:selected.provider,modelId:chat.model});
        const levels=await rpc.command('get_available_thinking_levels');ws.send(JSON.stringify({type:'model_state',levels:levels.levels,state:await rpc.command('get_state')}));
      }else if(msg.type==='compact'){
        if(rpc.compacting)throw new Error('The context is already being compacted.');
        if(rpc.busy)throw new Error('Wait for the response to finish.');
        // Busy keeps the engine from being replaced or prompted meanwhile. A slow local model can take many minutes.
        rpc.busy=rpc.compacting=true;
        try{await rpc.command('compact',{},COMPACT_TIMEOUT);}
        catch(error){if(!rpc.viewState.compaction?.aborted)throw error;}
        finally{rpc.busy=rpc.compacting=false;}
        broadcast(id,{type:'stats',data:await sessionStats(rpc)});
      }
    }catch(e){ws.send(JSON.stringify({type:'app_error',message:e.message}));}});
  });
  app.use('/vendor',express.static(path.join(root,'node_modules')));
  app.use(express.static(path.join(root,'public')));
  app.use((error,_req,res,_next)=>res.status(400).json({error:error.message}));
  await new Promise(resolve=>http.listen(port,hosted?.listen||'127.0.0.1',resolve));
  const address=`http://127.0.0.1:${http.address().port}`;
  // Start with the models saved last time so the window opens at once, then check
  // the API in the background. A slow or busy model server no longer delays startup.
  function refreshAtStartup(){
    if(connection.autoConnect===false||!(key||connection.provider==='local'))return;
    const saved=meta.connections.find(c=>c.id===connection.id);
    if(saved?.models?.length){models=saved.models;connected=true;}
    const target={id:connection.id,revision:connection.revision};
    const current=()=>connection.id===target.id&&connection.revision===target.revision&&!changingConnection;
    startupRefresh=(async()=>{
      try{
        const result=await connectionModels({...connection},key);
        if(!current())return;
        models=result.models;connectionNote=result.note;connected=models.length>0;connectionError=null;rememberProfile();await save();
      }catch(e){
        if(!current())return;
        if(connected)connectionNote='Using the models saved last time. '+e.message;else connectionError=e.message;
      }finally{startupRefresh=null;}
    })();
  }
  // In hosted mode the saved API keys unlock with the first login after a start.
  if(hosted)hosted.auth.onUnlock(async()=>{
    const unlocked=await vault.get();
    if(unlocked)secrets=JSON.parse(unlocked).keys||{};
    Object.assign(sessionKeys,secrets);key=secrets[credentialId(connection)]||'';
    refreshAtStartup();
  });
  else refreshAtStartup();
  if(autoStartUpdates)engine?.start();
  return {url:address,token,sockets:()=>[...wss.clients],close:()=>{engine?.close();if(hosted){hosted.close();http.closeAllConnections();}terminals.closeAll();for(const rpc of runners.values())rpc.close();for(const ws of wss.clients)ws.close();http.close();}};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  let hosted;
  if(process.env.JOLT_HOSTED==='1'){
    const {createHosted,hostedSettings}=await import('./hosted.mjs');
    try{hosted=await createHosted(hostedSettings(process.env));}
    catch(error){console.error('JoltDesk Web did not start: '+error.message);process.exit(1);}
  }
  const server=await startServer({port:Number(process.env.PORT)||4317,dataDir:process.env.BOLT_DATA_DIR,hosted});console.log(`JoltDesk is ready: ${server.url}`);
  for(const signal of hosted?['SIGINT','SIGTERM']:['SIGINT'])process.on(signal,()=>{server.close();process.exit();});
}
