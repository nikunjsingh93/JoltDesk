// App-owned runtime policy. No project extensions or configuration are loaded.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';

const MAX_SNAPSHOT_BYTES=5*1024*1024;
// A shell command returns nothing until it ends, so one that never finishes stalls the reply.
const SHELL_TIMEOUT_SECONDS=Number(process.env.BOLT_SHELL_TIMEOUT)||300;
// Searches that start at the filesystem or a drive root. This catches the usual forms
// that models write; it is not a security boundary. The time limit covers the rest.
const DISK_ROOT=String.raw`(?:\/(?:[a-z]\/?)?|[a-z]:[\\\/]?)`;
const ROOT_ARG=String.raw`(?:"${DISK_ROOT}"|'${DISK_ROOT}'|${DISK_ROOT})(?=\s|$|[;&|)])`;
const FIND_FROM_ROOT=new RegExp(String.raw`(?:^|[;&|(\n])\s*(?:sudo\s+)?find\s+(?:-[HLP]\s+)*${ROOT_ARG}`,'i');
const RECURSE_FROM_ROOT=new RegExp(String.raw`(?:^|[;&|(\n])\s*(?:Get-ChildItem|gci|ls|dir)\b(?=[^;|\n]*\s-r(?:ecurse)?\b)[^;|\n]*?\s(?:"[a-z]:[\\\/]?"|'[a-z]:[\\\/]?'|[a-z]:[\\\/]?)(?=\s|$|[;&|)])`,'i');
export function searchesWholeDisk(tool: string,command: string){
  if(tool==='powershell')return RECURSE_FROM_ROOT.test(command);
  // A shallow find from a root finishes quickly.
  return command.split(/[;&|\n]/).some(part=>FIND_FROM_ROOT.test(part)&&!/\s-maxdepth\s+[1-3]\b/.test(part));
}

// Shorter wording for the engine's built-in tools. Every request uses the same text,
// so the server's prompt cache still matches. Limits and editing rules are kept.
const COMPACT_TOOLS: Record<string,{description:string,parameters:Record<string,string>,items?:Record<string,string>}>={
  read:{description:'Read a text or image file. Text output stops at 2000 lines or 50KB; continue with offset and limit.',parameters:{path:'File path',offset:'First line, starting at 1',limit:'Maximum lines'}},
  write:{description:'Create or overwrite a file. Parent folders are created.',parameters:{path:'File path',content:'Full file content'}},
  edit:{description:'Replace exact text in one file. Each oldText must match a unique part of the original file and must not overlap another edit; merge nearby changes into one edit.',parameters:{path:'File path',edits:'Replacements, each matched against the original file'},items:{oldText:'Exact, unique text to replace',newText:'Replacement text'}},
  bash:{description:'Run a bash command in the working folder. Returns stdout and stderr, cut to the last 2000 lines or 50KB, only after the command ends. Never search the whole disk.',parameters:{command:'Command to run',timeout:'Timeout in seconds (default 300)'}},
  powershell:{description:'Run a PowerShell command in the working folder. Returns stdout and stderr, cut to the last 2000 lines or 50KB, only after the command ends. Never search the whole disk.',parameters:{command:'Command to run',timeout:'Timeout in seconds (default 300)'}},
  grep:{description:'Search file contents, respecting .gitignore. Returns path, line number and text, up to 100 matches.',parameters:{pattern:'Regex, or plain text with literal',path:'Folder or file (default: working folder)',glob:'File filter, such as *.ts or src/**/*.ts',ignoreCase:'Ignore case',literal:'Treat pattern as plain text',context:'Lines of context around each match',limit:'Maximum matches (default 100)'}},
  find:{description:'Find files by glob pattern, respecting .gitignore. Up to 1000 results.',parameters:{pattern:'Glob, such as **/*.json',path:'Folder (default: working folder)',limit:'Maximum results'}},
  ls:{description:'List a folder, including dotfiles. Folders end with /. Up to 500 entries.',parameters:{path:'Folder (default: working folder)',limit:'Maximum entries'}}
};
function compactTool(tool: any){
  const fn=tool?.function||tool;
  const compact=COMPACT_TOOLS[fn?.name];
  if(!compact||!fn.parameters?.properties)return tool;
  const properties: any={};
  for(const [key,value] of Object.entries<any>(fn.parameters.properties)){
    const next={...value};
    if(compact.parameters[key])next.description=compact.parameters[key];
    if(compact.items&&value.items?.properties){
      next.items={...value.items,properties:Object.fromEntries(Object.entries<any>(value.items.properties).map(([k,v])=>[k,compact.items![k]?{...v,description:compact.items![k]}:v]))};
    }
    properties[key]=next;
  }
  const updated={...fn,description:compact.description,parameters:{...fn.parameters,properties}};
  return tool?.function?{...tool,function:updated}:updated;
}
function snapshot(input: any,ctx: any){
  let file=String(input?.path??input?.file_path??'');
  if(file.startsWith('@'))file=file.slice(1);
  if(file==='~'||/^~[\\/]/.test(file))file=homedir()+file.slice(1);
  const full=resolve(ctx?.cwd||process.cwd(),file);
  try{
    const stat=statSync(full);
    if(!stat.isFile()||stat.size>MAX_SNAPSHOT_BYTES)return {path:full,exists:true,tracked:false,data:null};
    return {path:full,exists:true,tracked:true,data:readFileSync(full).toString('base64')};
  }catch(error: any){
    return error?.code==='ENOENT'?{path:full,exists:false,tracked:true,data:null}:{path:full,exists:true,tracked:false,data:null};
  }
}

export default function(pi: any) {
  const modes=['chat','read','ask','bypass'];
  let mode=modes.includes(process.env.BOLT_PERMISSION_MODE||'')?process.env.BOLT_PERMISSION_MODE:'chat';
  const readTools=['read','grep','find','ls'];
  const fullTools=['read','write','edit','bash','powershell','grep','find','ls'];
  const webUrl=process.env.BOLT_WEB_URL;
  const webKey=process.env.BOLT_WEB_KEY;
  const delegateUrl=process.env.BOLT_DELEGATE_URL,delegateKey=process.env.BOLT_DELEGATE_KEY;
  const browserActions=['browser_click','browser_type','browser_press'];
  const browserTools=['browser_open','browser_read','browser_console','browser_click','browser_type','browser_press','browser_scroll','browser_screenshot'];
  const webTools=['web_search','browse_page',...browserTools];
  let webEnabled=false;
  // Clicking and typing need one approval per chat unless the user chose bypass.
  let browserApproved=false;
  const object=(properties:any,required:string[]=[])=>({type:'object',properties,required,additionalProperties:false});
  const element={type:'integer',description:'Element number from the latest listing'};
  const logLines=(entries:any[])=>entries.map(e=>`[${e.level}] ${e.text}${e.source?` (${e.source}${e.line?':'+e.line:''})`:''}`).join('\n');
  // Errors travel with every page result, so a broken page is not judged from its looks alone.
  const problemText=(result:any)=>result.console?.length?`\n\nConsole errors and warnings from this page (fix the cause before judging a screenshot):\n${logLines(result.console)}`:'';
  // Formats a browser snapshot: page text plus numbered elements the agent can act on.
  const pageText=(result:any)=>{
    const scroll=result.scroll&&result.scroll.height>result.scroll.view+8
      ?`\nScroll: ${Math.round(100*(result.scroll.top+result.scroll.view)/result.scroll.height)}% of the page is above the bottom of the window${result.scroll.top+result.scroll.view<result.scroll.height-8?', more below':''}.`:'';
    return `${result.title}\n${result.url}${scroll}\n\nPage text:\n${result.text||'(no text)'}\n\nInteractive elements (use the number with browser_click or browser_type):\n${result.elements||'(none found)'}${problemText(result)}`;
  };
  if(webUrl&&webKey){
    const browser=process.env.BOLT_BROWSER==='1';
    for(const tool of [
      {name:'web_search',label:'Search the web',kind:'search',parameters:object({query:{type:'string'}},['query']),description:'Find public web pages. Use the returned source URLs to cite the answer.'},
      {name:'browse_page',label:'Read a web page',kind:'browse',parameters:object({url:{type:'string'}},['url']),description:'Read the text and links of a public URL without running its scripts. Follow a link by calling this tool with its URL.'},
      ...(browser?[
        {name:'browser_open',label:'Open in JoltDesk browser',kind:'browser-open',parameters:object({url:{type:'string',description:'Web address, localhost URL, or full path of a local file'}},['url']),description:'Open a page or local file in JoltDesk’s browser, running its scripts. Use this instead of shell commands to open pages for inspection. Local files require Read files permission; web pages require Web. Returns page text and numbered elements.'},
        {name:'browser_read',label:'Read the browser page',kind:'browser-read',parameters:object({}),description:'Read the open page: text and numbered elements. Use it for the page the user is viewing or to refresh element numbers.'},
        {name:'browser_console',label:'Read the browser console',kind:'browser-console',parameters:object({}),description:'Read the open page’s console: errors, warnings, logs and failed loads. Check it first when a page is blank or misbehaves.'},
        {name:'browser_click',label:'Click in the browser',kind:'browser-click',parameters:object({element},['element']),description:'Click a numbered element on the open page. Returns the updated page.'},
        {name:'browser_type',label:'Type in the browser',kind:'browser-type',parameters:object({element,text:{type:'string'},submit:{type:'boolean',description:'Press Enter after typing'},clear:{type:'boolean',description:'Replace existing text (default true)'}},['element','text']),description:'Type into a numbered text field, optionally pressing Enter. Returns the updated page. Never for passwords.'},
        {name:'browser_press',label:'Press keys in the browser',kind:'browser-press',parameters:object({key:{type:'string',description:'Enter, Tab, Escape, Backspace, Delete, Space, ArrowUp, ArrowDown, ArrowLeft, ArrowRight, PageUp, PageDown, Home, End, a letter or a digit. Join with + to press together: ArrowUp+ArrowRight'},seconds:{type:'number',description:'Hold for this long. Without it, a short tap'},steps:{type:'array',description:'Instead of key: several holds in a row, up to 30 seconds in all',items:object({key:{type:'string'},seconds:{type:'number'}},['key','seconds'])}}),description:'Press or hold keys on the open page. To test a game, hold its controls for seconds or pass steps. Returns the page as it was while the last keys were down.'},
        {name:'browser_scroll',label:'Scroll the browser',kind:'browser-scroll',parameters:object({direction:{type:'string',enum:['down','up']},pages:{type:'number',description:'Screens to scroll (default 1)'}},['direction']),description:'Scroll the open page. Returns the updated page.'},
        {name:'browser_screenshot',label:'Screenshot the browser',kind:'browser-screenshot',parameters:object({}),description:'Screenshot the open page to check how it looks. Needs a model that accepts images.'}
      ]:[])
    ]){
      pi.registerTool({
        name:tool.name,label:tool.label,description:tool.description,defaultActive:false,
        parameters:tool.parameters,
        async execute(_id:string,input:any,signal?:AbortSignal){
          const response=await fetch(webUrl,{
            method:'POST',headers:{'Content-Type':'application/json','X-Bolt-Web-Key':webKey},
            body:JSON.stringify({kind:tool.kind,input:input||{}}),signal
          });
          const result=await response.json();
          if(!response.ok)throw new Error(result.error||'Web request failed.');
          if(tool.kind==='search'){
            const sources=result.sources;
            return {content:[{type:'text',text:sources.map((source:any)=>source.title+'\n'+source.url+'\n'+source.snippet).join('\n\n')||'No search results.'}],details:{sources}};
          }
          const sources=/^https?:/.test(result.url||'')?[{url:result.url,title:result.title}]:[];
          if(tool.kind==='browse')return {content:[{type:'text',text:result.title+'\n'+result.url+'\n\n'+result.text+'\n\nLinks:\n'+result.links.map((link:any)=>link.title+' — '+link.url).join('\n')}],details:{sources}};
          if(tool.kind==='browser-screenshot')return {content:[{type:'image',data:result.image,mimeType:result.mimeType},{type:'text',text:`Screenshot of ${result.title}\n${result.url}${problemText(result)}`}],details:{sources}};
          if(tool.kind==='browser-console')return {content:[{type:'text',text:`Console of ${result.title}\n${result.url}\n\n${result.console?.length?logLines(result.console):'No console messages since the page loaded.'}`}],details:{sources}};
          return {content:[{type:'text',text:pageText(result)}],details:{sources}};
        }
      });
    }
  }
  if(delegateUrl&&delegateKey){
    pi.registerTool({name:'delegate_tasks',label:'Delegate tasks',description:'Delegate independent tasks to configured workers in parallel. For questions, use mode questions: workers have no file or web tools, so include all needed context in each task. For project edits, use mode coding: workers use separate Git worktrees and coding needs Ask or Bypass plus a clean committed project. Review their results; do not apply changes without user review. Workers in task order: '+(process.env.BOLT_DELEGATE_WORKERS||'[]'),defaultActive:false,
      parameters:object({mode:{type:'string',enum:['questions','coding'],description:'questions for independent answers without tools or Git; coding for project edits in Git worktrees. Defaults to questions.'},tasks:{type:'array',description:'One independent task per configured worker, in worker order. Include all context each worker needs.',items:{type:'string'},minItems:1,maxItems:3}},['tasks']),
      async execute(_id:string,input:any,signal?:AbortSignal){
        const response=await fetch(delegateUrl,{method:'POST',headers:{'Content-Type':'application/json','X-Bolt-Worker-Key':delegateKey},body:JSON.stringify(input),signal});
        const result=await response.json();if(!response.ok)throw new Error(result.error||'Worker tasks failed.');
        return {content:[{type:'text',text:JSON.stringify(result)}]};
      }});
  }
  // MCP servers the user turned on for this chat. Their tools are named mcp__<server>__<tool>.
  let mcp: Record<string,any>={};
  try{mcp=JSON.parse(process.env.BOLT_MCP||'{}');}catch{}
  const mcpPrefix=(name: string)=>`mcp__${name.replace(/[^A-Za-z0-9_]/g,'_')}__`;
  for(const [name,server] of Object.entries(mcp))pi.registerMcpServer(name,server.config);
  // Finds the server and plain tool name behind an engine tool name, if the user selected the tool.
  const mcpTool=(toolName: string)=>{
    for(const [name,server] of Object.entries(mcp)){
      const prefix=mcpPrefix(name);if(!toolName.startsWith(prefix))continue;
      const tool=toolName.slice(prefix.length),selected=server.config.toolExposure;
      if(selected&&selected[tool]!=='direct')return null;
      return {server:server.label||name,tool,readOnly:server.readOnly?.includes(tool)===true};
    }
    return null;
  };
  // Sorted, so the order in which servers connect does not change the start of the prompt.
  const mcpToolNames=(level: string)=>level==='chat'?[]:pi.getAllTools().map((t: any)=>t.name).filter((name: string)=>{const t=mcpTool(name);return t&&(level!=='read'||t.readOnly);}).sort();
  // Local model servers cache the processed prompt by its prefix. For them every tool
  // stays declared in a fixed order and the system prompt never changes, so toggling
  // Web or permissions does not force the whole conversation to be processed again.
  // Permissions are enforced when a tool is called instead.
  const stableTools=process.env.BOLT_STABLE_TOOLS==='1';
  // Hosted mode asks the agent to try the web pages it builds before it calls them done.
  const checkPages=process.env.BOLT_CHECK_PAGES==='1';
  const checkNote=' After you build or change a web page or browser game, test it before you say it is done: open its full file path with browser_open, read browser_console, look at it with browser_screenshot if you can see images, and try its main controls with browser_click, browser_type or browser_press. Play a game for a while by holding its keys with seconds or steps. Fix what is broken and check again. Say what you tested and what you could not. Skip this for questions and for small text edits.';
  // JoltDesk Web can include Android build tools. The desktop app does not mention them.
  const androidNote=checkPages&&process.env.ANDROID_HOME&&existsSync(process.env.ANDROID_HOME+'/platforms')?` Android build tools are installed: JDK 21, gradle, and the SDK in ${process.env.ANDROID_HOME}. To make an APK, set namespace, compileSdk and minSdk, run "gradle assembleDebug" in the project, and tell the user the path of the .apk file. There is no emulator and no NDK.`:'';
  const known=()=>new Set(pi.getAllTools().map((t: any)=>t.name));
  const toolsFor=(level: string,web: boolean)=>[...(level==='chat'?[]:level==='read'?readTools:fullTools),...(delegateUrl?['delegate_tasks']:[]),...(web?['web_search','browse_page']:[]),...((web||level!=='chat')?browserTools:[]),...mcpToolNames(level)];
  const allowed=()=>{const k=known();return toolsFor(mode!,webEnabled).filter(name=>k.has(name));};
  // A chat declares only the tools it has needed so far, and the set never shrinks:
  // a new chat-only chat sends no tool definitions, and toggling back and forth does
  // not change the start of the prompt. The server keeps the high-water mark per chat.
  let declaredMode=modes.includes(process.env.BOLT_DECLARED_MODE||'')?process.env.BOLT_DECLARED_MODE!:'chat';
  let declaredWeb=process.env.BOLT_DECLARED_WEB==='1';
  const declared=()=>{const k=known();return toolsFor(declaredMode,declaredWeb).filter(name=>k.has(name));};
  const names=allowed;
  function apply(next: string){
    mode=next;
    if(modes.indexOf(next)>modes.indexOf(declaredMode))declaredMode=next;
    if(webEnabled)declaredWeb=true;
    pi.setActiveTools(stableTools?declared():allowed());
  }
  const report=(ctx: any)=>ctx.ui.notify('BOLT_STATE:'+JSON.stringify({mode,webEnabled,tools:names(),declaredMode,declaredWeb}),'info');
  pi.on('session_start',()=>apply(mode!));
  // MCP servers connect after the session starts, so pick up their tools before each request.
  if(Object.keys(mcp).length)pi.on('before_agent_start',()=>{apply(mode!);});
  pi.registerCommand('bolt-capabilities',{description:'Report app permissions',handler:async(_args: string,ctx: any)=>report(ctx)});
  pi.registerCommand('bolt-web',{description:'Set web access for this chat',handler:async(args:string,ctx:any)=>{
    webEnabled=args.trim()==='on'&&!!webUrl&&!!webKey;
    apply(mode!);
    report(ctx);
  }});
  pi.registerCommand('bolt-permissions',{description:'Apply app permissions',handler:async(args: string,ctx: any)=>{
    const [next,continuation]=args.trim().split(/\s+/);if(!modes.includes(next))throw new Error('Invalid app permission mode.');
    const previous=mode;apply(next);report(ctx);
    if(continuation==='continue'&&modes.indexOf(next)>modes.indexOf(previous!))pi.sendMessage({customType:'bolt-permissions',content:`Application permission update: ${next}. Current tools: ${names().join(', ')||'none'}. Continue the user's unfinished request using these tools. Do not repeat actions already completed successfully. Earlier assistant statements about unavailable tools may be outdated.`,display:false},{triggerTurn:true,deliverAs:'steer'});
  }});
  // The engine turns on MCP tools by itself when a server connects. Keep only the ones this
  // request may list, last and in a fixed order, so the cached start of the prompt is stable.
  const requestTools=(tools: any[],listed: string[])=>{
    const name=(tool: any)=>tool?.function?.name||tool?.name||'';
    const external=tools.filter(t=>name(t).startsWith('mcp__')&&listed.includes(name(t))).sort((a,b)=>name(a)<name(b)?-1:1);
    return [...tools.filter(t=>!name(t).startsWith('mcp__')).map(compactTool),...external];
  };
  // Rough size of what is sent, so the UI can show an estimate when the server reports no prompt progress.
  const promptChars=(p: any)=>{try{return JSON.stringify(p.messages??p.input??p.instructions??'').length+JSON.stringify(p.tools??[]).length;}catch{return 0;}};
  pi.on('before_provider_request',(event: any,ctx: any)=>{
    const tools=names();
    const listed=stableTools?declared():tools;
    const section='<tools>\n'+(listed.length?listed.map((n: string)=>'- '+n).join('\n'):'(none)')+'\n</tools>';
    const notice=`\n\n<bolt_permissions>Current app permission mode: ${mode}. Available executable tools: ${tools.join(', ')||'none'}. ${mode==='chat'?(webEnabled?'Public web search and page reading are available.':'This is chat only.'):mode==='read'?'File reading and search are allowed.':mode==='ask'?'Use the tools to do the requested work; the app asks before edits or commands.':'The user enabled bypass: use the available tools to complete requested file edits and commands without another permission request.'} Use browser_open and browser_screenshot to inspect pages, not shell commands that launch an external browser.${checkPages&&tools.includes('browser_open')&&tools.includes('write')?checkNote:''}${tools.includes('bash')?androidNote:''} When an attachment supplies a path, use that exact path for file tools. Current capabilities supersede earlier assistant statements about unavailable tools. Do not claim a file was saved unless a tool succeeded.</bolt_permissions>`;
    // Pi's documentation pointers only help when asking about the harness itself.
    const rewrite=(s: string)=>s.replace(/<tools>[\s\S]*?<\/tools>/g,section).replace(/\n*<bolt_permissions>[\s\S]*?<\/bolt_permissions>/g,'').replace(/\n*<docs>[\s\S]*?<\/docs>/g,'');
    if(stableTools&&Array.isArray(event.payload?.messages)){
      // The system prompt stays identical; the current permissions go at the end.
      const fixed='\n\n<bolt_permissions>The app decides which of the listed tools may run, and the user can change that during the chat. The <bolt_permission_state> note at the end of the latest message is current and overrides anything earlier. A call to a tool that is not allowed is blocked with a reason. Do not claim a file was saved unless a tool succeeded.</bolt_permissions>';
      const state='\n\n<bolt_permission_state>'+notice.trim().replace(/^<bolt_permissions>|<\/bolt_permissions>$/g,'')+'</bolt_permission_state>';
      const payload={...event.payload,stream:true};
      if(Array.isArray(payload.tools))payload.tools=requestTools(payload.tools,listed);
      if(process.env.BOLT_LLAMA_TIMINGS==='1'){payload.timings_per_token=true;payload.return_progress=true;}
      if(process.env.BOLT_AUTO_OUTPUT==='1'){delete payload.max_tokens;delete payload.max_completion_tokens;delete payload.max_output_tokens;}
      let first=true;
      payload.messages=payload.messages.map((m: any)=>{if(m.role!=='system'&&m.role!=='developer')return m;if(typeof m.content!=='string')return m;const content=rewrite(m.content)+(first?fixed:'');first=false;return {...m,content};});
      if(first)payload.messages.unshift({role:'system',content:section+fixed});
      const last=payload.messages.length-1,tail=payload.messages[last];
      if(tail&&tail.role!=='system'&&tail.role!=='developer'){
        const content=typeof tail.content==='string'?tail.content+state:Array.isArray(tail.content)?[...tail.content,{type:'text',text:state.trim()}]:state.trim();
        payload.messages[last]={...tail,content};
      }
      ctx.ui.notify('BOLT_REQUEST:'+JSON.stringify({mode,tools,promptChars:promptChars(payload),stream:payload.stream,declaredTools:(payload.tools||[]).map((t: any)=>t.function?.name||t.name).filter(Boolean)}),'info');
      return payload;
    }
    const payload={...event.payload,stream:true};
    if(Array.isArray(payload.tools))payload.tools=requestTools(payload.tools,listed);
    // llama.cpp servers stream prompt_progress chunks while they read a long prompt.
    if(process.env.BOLT_LLAMA_TIMINGS==='1'&&ctx.model?.provider==='bolt-local'){payload.timings_per_token=true;payload.return_progress=true;}
    if(process.env.BOLT_AUTO_OUTPUT==='1'&&ctx.model?.provider==='bolt-local'){delete payload.max_tokens;delete payload.max_completion_tokens;delete payload.max_output_tokens;}
    if(Array.isArray(payload.messages)){
      let first=true;payload.messages=payload.messages.map((m: any)=>{if(m.role!=='system'&&m.role!=='developer')return m;if(typeof m.content!=='string')return m;const content=rewrite(m.content)+(first?notice:'');first=false;return {...m,content};});
      if(first)payload.messages.unshift({role:'system',content:section+notice});
    }else if(typeof payload.instructions==='string')payload.instructions=rewrite(payload.instructions)+notice;
    else if(Array.isArray(payload.input)){
      let first=true;payload.input=payload.input.map((m: any)=>{
        if(m.role!=='system'&&m.role!=='developer')return m;
        const suffix=first?notice:'';first=false;
        if(typeof m.content==='string')return {...m,content:rewrite(m.content)+suffix};
        if(Array.isArray(m.content)){let appended=false;return {...m,content:m.content.map((p: any)=>{if(typeof p.text!=='string')return p;const text=rewrite(p.text)+(appended?'':suffix);appended=true;return {...p,text};})};}
        return m;
      });if(first)payload.input.unshift({role:'system',content:section+notice});
    }
    ctx.ui.notify('BOLT_REQUEST:'+JSON.stringify({mode,tools,promptChars:promptChars(payload),stream:payload.stream,declaredTools:(payload.tools||[]).map((t: any)=>t.function?.name||t.name).filter(Boolean)}),'info');
    return payload;
  });
  // The engine sends compaction summaries without the provider events above, so there would be
  // nothing to show. While a compaction runs, watch its model requests directly. The response
  // reaches the engine unchanged, and only counters leave it, never conversation text.
  let stopCompactionWatch: (()=>void)|undefined;
  const watchCompaction=(ctx: any)=>{
    stopCompactionWatch?.();
    const original=globalThis.fetch;let requests=0,latest=0;
    const watched=async(input: any,init: any)=>{
      let payload: any;try{payload=typeof init?.body==='string'?JSON.parse(init.body):undefined;}catch{}
      if(!payload||!(Array.isArray(payload.messages)||Array.isArray(payload.input)))return original(input,init);
      const request=++requests;let sent=0,state='processing',chars=0;latest=request;
      const report=(extra: Record<string,number>={},force=false)=>{
        // A split turn can send two requests at once. Follow the newest, so the numbers do not jump.
        const now=Date.now();if(request!==latest||(!force&&now-sent<250))return;sent=now;
        ctx.ui.notify('BOLT_COMPACTION:'+JSON.stringify({request,state,estimate:Math.ceil(promptChars(payload)/4),output:Math.ceil(chars/4),...extra}),'info');
      };
      report({},true);
      if(process.env.BOLT_LLAMA_TIMINGS==='1'&&ctx.model?.provider==='bolt-local'&&Array.isArray(payload.messages)&&payload.stream)init={...init,body:JSON.stringify({...payload,return_progress:true})};
      const response=await original(input,init);
      if(!response.ok||!response.body)return response;
      const decoder=new TextDecoder();let buffer='';
      const read=(line: string)=>{
        if(!line.startsWith('data:'))return;
        let data: any;try{data=JSON.parse(line.slice(5));}catch{return;}
        const p=data?.prompt_progress;
        if(p&&Number(p.total)>0&&!chars){const counts: Record<string,number>={};for(const k of ['total','cache','processed'])if(Number.isFinite(p[k])&&p[k]>=0)counts[k]=p[k];report(counts,true);}
        const d=data?.choices?.[0]?.delta,thinking=d?.reasoning_content||d?.reasoning||(/^response\.reasoning\w*\.delta$/.test(data?.type)?data.delta:''),text=d?.content||(data?.type==='response.output_text.delta'?data.delta:'');
        if(typeof thinking==='string'&&thinking){chars+=thinking.length;const first=state!=='thinking';state='thinking';report({},first);}
        if(typeof text==='string'&&text){chars+=text.length;const first=state!=='writing';state='writing';report({},first);}
      };
      const body=response.body.pipeThrough(new TransformStream({transform(chunk: any,controller: any){
        controller.enqueue(chunk);
        try{buffer+=decoder.decode(chunk,{stream:true});const lines=buffer.split(/\r?\n/);buffer=lines.pop()||'';lines.forEach(read);}catch{}
      }}));
      return new Response(body,{status:response.status,statusText:response.statusText,headers:response.headers});
    };
    globalThis.fetch=Object.assign(watched,original) as any;
    stopCompactionWatch=()=>{if(globalThis.fetch===watched as any)globalThis.fetch=original;stopCompactionWatch=undefined;};
  };
  pi.on('session_before_compact',(_event: any,ctx: any)=>watchCompaction(ctx));
  for(const name of ['session_compact','session_compact_failed'])pi.on(name,()=>stopCompactionWatch?.());
  pi.on('after_provider_response',(event: any,ctx: any)=>{
    const h=event.headers;const read=(name: string)=>typeof h?.get==='function'?h.get(name):h?.[name];
    ctx.ui.notify('BOLT_RESPONSE:'+JSON.stringify({status:event.status,contentType:read('content-type'),contentEncoding:read('content-encoding')}),'info');
  });
  pi.on('provider_stream_event',(event: any,ctx: any)=>{
    const progress=event.data?.prompt_progress;
    if(progress&&typeof progress==='object'){
      // Only numeric counters leave the engine, never prompt content.
      const counts: Record<string,number>={};
      for(const k of ['total','cache','processed','time_ms'])if(typeof progress[k]==='number'&&Number.isFinite(progress[k])&&progress[k]>=0)counts[k]=progress[k];
      if(counts.total>0)ctx.ui.notify('BOLT_PROGRESS:'+JSON.stringify(counts),'info');
    }
    const t=event.data?.timings;if(!t||typeof t!=='object')return;
    // Preserve only numeric performance counters, never provider payloads or content.
    const timings: Record<string,number>={};
    for(const k of ['predicted_n','predicted_ms','predicted_per_second','prompt_n','prompt_ms','prompt_per_second','cache_n'])if(typeof t[k]==='number'&&Number.isFinite(t[k])&&t[k]>=0)timings[k]=t[k];
    if(Object.keys(timings).length)ctx.ui.notify('BOLT_TIMINGS:'+JSON.stringify(timings),'info');
  });
  pi.on('tool_call',async(event: any,ctx: any)=>{
    if(!names().includes(event.toolName))return {block:true,reason:`${event.toolName} is not allowed right now. The chat is in ${mode} mode${webEnabled?'':' with Web off'}. Ask the user to change the permission${webTools.includes(event.toolName)?' or turn on Web':''} if this tool is needed.`};
    if(browserActions.includes(event.toolName)&&mode!=='bypass'&&!browserApproved){
      const allowed=await ctx.ui.confirm('Allow browser actions?',`The agent wants to ${event.toolName.replace('browser_','')} in the JoltDesk browser:\n\n${JSON.stringify(event.input,null,2)}\n\nAllowing applies to the rest of this chat. The agent can never type into password fields.`);
      if(!allowed)return {block:true,reason:'User declined browser actions.'};
      browserApproved=true;
    }
    const external=mcpTool(event.toolName);
    if(external){
      if(external.readOnly||mode==='bypass')return;
      // Text such as scripts is shown as written, so it can be read before it is allowed.
      const details=Object.entries(event.input||{}).map(([key,value])=>`${key}: ${typeof value==='string'?(value.includes('\n')?'\n'+value:value):JSON.stringify(value,null,2)}`).join('\n');
      if(!await ctx.ui.confirm(`Allow ${external.server}: ${external.tool}?`,details||'No details were given.'))return {block:true,reason:'User declined this tool action.'};
      return;
    }
    if(!['write','edit','bash','powershell'].includes(event.toolName))return;
    const shell=event.toolName==='bash'||event.toolName==='powershell';
    // Checked before approval, so the user is not asked about a command that cannot run.
    if(shell&&searchesWholeDisk(event.toolName,String(event.input?.command??'')))return {block:true,reason:'Not run: this command searches the whole disk, which can take many minutes. No part of it ran. Search a specific folder instead, such as the working folder or the folder the user named. If you already know where the file is likely to be, list that folder first and read the result before searching further.'};
    if(mode!=='bypass'){
      if(mode!=='ask')return {block:true,reason:'File edits and commands are disabled in this permission mode.'};
      const allowed=await ctx.ui.confirm(`Allow ${event.toolName}?`,JSON.stringify(event.input,null,2));
      if(!allowed)return {block:true,reason:'User declined this tool action.'};
    }
    // Record the file's exact bytes before an approved edit so the app can show and undo it.
    if(event.toolName==='write'||event.toolName==='edit')ctx.ui.notify('BOLT_SNAPSHOT:'+JSON.stringify(snapshot(event.input,ctx)),'info');
    else ctx.ui.notify('BOLT_SNAPSHOT:'+JSON.stringify({command:event.toolName}),'info');
    if(shell&&event.input&&!(Number(event.input.timeout)>0))event.input.timeout=SHELL_TIMEOUT_SECONDS;
  });
  pi.registerCommand('bolt-note',{description:'Add an app note to the conversation context',handler:async(args:string)=>{
    pi.sendMessage({customType:'bolt-note',content:args.trim(),display:false});
  }});
}
