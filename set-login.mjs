// Sets the username and password of JoltDesk Web. Run it in a terminal:
//   node set-login.mjs
// The password is typed here and never shown, logged or stored as text.
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { MIN_PASSWORD, readLogin, writeLogin } from './hosted-auth.mjs';

const dataDir=process.env.BOLT_DATA_DIR||path.join(path.dirname(fileURLToPath(import.meta.url)),'.bolt-data');
if(!process.stdin.isTTY){console.error('Run this in an interactive terminal.');process.exit(1);}
let hidden=false;
const output=new Writable({write(chunk,encoding,done){if(!hidden)process.stdout.write(chunk,encoding);done();}});
const rl=createInterface({input:process.stdin,output,terminal:true});
rl.on('SIGINT',()=>{process.stdout.write('\nCancelled. Nothing was changed.\n');process.exit(130);});
const ask=(question,secret=false)=>new Promise(resolve=>{
  rl.question(question,answer=>{if(secret)process.stdout.write('\n');hidden=false;resolve(answer);});
  hidden=secret;
});
try{
  const existing=await readLogin(dataDir).catch(()=>null);
  let currentPassword='';
  if(existing){
    console.log(`A login for "${existing.username}" exists.`);
    currentPassword=await ask('Current password (leave empty if you forgot it; saved API keys are then removed): ',true);
    if(!currentPassword&&(await ask('Remove the saved API keys and set a new login? Type yes: ')).trim().toLowerCase()!=='yes'){console.log('Nothing was changed.');process.exit(1);}
  }
  const username=(await ask(`Username${existing?` [${existing.username}]`:''}: `)).trim()||existing?.username;
  const password=await ask(`New password (at least ${MIN_PASSWORD} characters): `,true);
  if(await ask('Repeat the password: ',true)!==password)throw new Error('The passwords do not match. Nothing was changed.');
  await writeLogin(dataDir,{username,password,currentPassword});
  console.log('Login saved. Restart JoltDesk Web if it is running.');
}catch(error){console.error(error.message);process.exitCode=1;}
finally{rl.close();}
