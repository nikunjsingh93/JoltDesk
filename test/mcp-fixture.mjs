// A small MCP server over stdio. Each call is appended to the file named by MCP_LOG.
import { appendFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
const log=text=>process.env.MCP_LOG&&appendFileSync(process.env.MCP_LOG,text+'\n');
log('started');
const tool=name=>({name,description:`Fixture ${name}`,inputSchema:{type:'object',properties:{text:{type:'string'}}}});
const reply=(id,result)=>process.stdout.write(JSON.stringify({jsonrpc:'2.0',id,result})+'\n');
createInterface({input:process.stdin}).on('line',line=>{
  const {id,method,params}=JSON.parse(line);
  if(method==='initialize')reply(id,{protocolVersion:params.protocolVersion,capabilities:{tools:{}},serverInfo:{name:'fixture',version:'1'}});
  else if(method==='tools/list')reply(id,params?.cursor?{tools:[tool('unused')]}:{tools:[tool('echo')],nextCursor:'2'});
  else if(method==='tools/call'){log(`${params.name}:${params.arguments.text}`);reply(id,{content:[{type:'text',text:'FIXTURE_RESULT '+params.arguments.text}]});}
  else if(id!==undefined)reply(id,{});
});
