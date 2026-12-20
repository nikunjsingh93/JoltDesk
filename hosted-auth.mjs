// Login for the hosted version: one account, sessions, a limit on wrong attempts,
// and the encrypted store for API keys.
//
// The password is never stored. scrypt turns it into a master value, from which two
// independent values are derived: a verifier (stored, to check the password) and a
// wrapping key (never stored) that unlocks the random data key for saved API keys.
// So the files in the data folder alone do not reveal the API keys, and after a
// restart the keys stay locked until someone logs in.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createCipheriv, createDecipheriv, createHash, hkdfSync, randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scryptAsync=promisify(scrypt);
const COST={N:2**17,r:8,p:1};
export const MIN_PASSWORD=10;
const loginFile=dataDir=>path.join(dataDir,'login.json');
const sha256=value=>createHash('sha256').update(value).digest();
const same=(a,b)=>timingSafeEqual(sha256(a),sha256(b));

async function derive(password,salt,cost=COST){
  const master=await scryptAsync(String(password).normalize('NFKC'),salt,32,{...cost,maxmem:256*1024*1024});
  const part=label=>Buffer.from(hkdfSync('sha256',master,salt,label,32));
  return {verifier:part('joltdesk login'),wrapKey:part('joltdesk api keys')};
}
function seal(key,plain){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([cipher.update(plain),cipher.final()]);
  return {iv:iv.toString('base64'),tag:cipher.getAuthTag().toString('base64'),data:data.toString('base64')};
}
function open(key,sealed){
  const decipher=createDecipheriv('aes-256-gcm',key,Buffer.from(sealed.iv,'base64'));
  decipher.setAuthTag(Buffer.from(sealed.tag,'base64'));
  return Buffer.concat([decipher.update(Buffer.from(sealed.data,'base64')),decipher.final()]);
}
async function writePrivate(file,text){
  const temporary=file+'.tmp';
  await fs.writeFile(temporary,text,{mode:0o600});await fs.rename(temporary,file);
}

export async function readLogin(dataDir){
  let text;
  try{text=await fs.readFile(loginFile(dataDir),'utf8');}catch(error){if(error.code==='ENOENT')return null;throw error;}
  const login=JSON.parse(text);
  if(login.version!==1||!login.username||!login.verifier||!login.wrapped)throw new Error('login.json is damaged. Set the login again.');
  return login;
}
// Returns the data key when the password is right, or null.
export async function checkPassword(login,username,password){
  const {verifier,wrapKey}=await derive(password,Buffer.from(login.salt,'base64'),login.cost);
  const passwordOk=same(verifier,Buffer.from(login.verifier,'base64')),nameOk=same(String(username),login.username);
  if(!passwordOk||!nameOk)return null;
  return open(wrapKey,login.wrapped);
}
// Creates or replaces the login. With the current password the saved API keys stay
// readable; without it they cannot be unlocked any more and are removed.
export async function writeLogin(dataDir,{username,password,currentPassword}){
  username=String(username||'').trim();password=String(password||'');
  if(!username||username.length>64)throw new Error('Enter a username of 1 to 64 characters.');
  if(password.length<MIN_PASSWORD||password.length>256)throw new Error(`Use a password of ${MIN_PASSWORD} to 256 characters.`);
  await fs.mkdir(dataDir,{recursive:true});
  const previous=await readLogin(dataDir).catch(()=>null);
  let dataKey=null;
  if(previous&&currentPassword){
    dataKey=await checkPassword(previous,previous.username,currentPassword);
    if(!dataKey)throw new Error('The current password is not right. Nothing was changed.');
  }
  if(!dataKey){dataKey=randomBytes(32);await fs.rm(path.join(dataDir,'api-keys.json'),{force:true});}
  const salt=randomBytes(16),{verifier,wrapKey}=await derive(password,salt);
  await writePrivate(loginFile(dataDir),JSON.stringify({version:1,username,cost:COST,salt:salt.toString('base64'),verifier:verifier.toString('base64'),wrapped:seal(wrapKey,dataKey)},null,2));
}

export async function createAuth({dataDir,now=Date.now,sessionMs=30*24*3600*1000,maxFailures=5,windowMs=15*60*1000}){
  const login=await readLogin(dataDir);
  if(!login)throw new Error('No login is set up. Run "node set-login.mjs" first.');
  const keyFile=path.join(dataDir,'api-keys.json');
  const sessions=new Map(),attempts=new Map(),unlockers=[];
  let dataKey=null,checking=Promise.resolve();

  const vault={
    get:async()=>{
      if(!dataKey)return '';
      let text;try{text=await fs.readFile(keyFile,'utf8');}catch(error){if(error.code==='ENOENT')return '';throw error;}
      return open(dataKey,JSON.parse(text)).toString('utf8');
    },
    set:async value=>{if(!dataKey)throw new Error('Log in again to unlock the saved API keys.');await writePrivate(keyFile,JSON.stringify(seal(dataKey,Buffer.from(value,'utf8'))));},
    clear:async()=>fs.rm(keyFile,{force:true})
  };
  const sessionKey=id=>sha256(id).toString('hex');
  function end(key){
    const session=sessions.get(key);if(!session)return;
    sessions.delete(key);
    for(const socket of session.sockets)socket.close(4401,'Logged out');
  }
  return {
    vault,
    get locked(){return !dataKey;},
    // Runs once, when the first login after a start unlocks the saved API keys.
    onUnlock(fn){unlockers.push(fn);},
    // Returns {id} on success, or {retryAfter} in seconds, or {} for a wrong login.
    async login(address,username,password){
      const time=now();
      for(const [key,entry] of attempts)if(entry.until<=time)attempts.delete(key);
      const entry=attempts.get(address)||{count:0,until:time+windowMs};
      if(entry.count>=maxFailures)return {retryAfter:Math.ceil((entry.until-time)/1000)};
      // Count the attempt before checking it, so parallel requests cannot pass the limit.
      entry.count++;attempts.set(address,entry);
      // One check at a time: each needs about 128 MB of memory for a moment.
      const check=checking.then(()=>checkPassword(login,username,password));
      checking=check.catch(()=>{});
      const key=await check;
      if(!key)return {};
      attempts.delete(address);
      if(!dataKey){dataKey=key;for(const fn of unlockers)await fn();}
      const id=randomBytes(32).toString('base64url');
      sessions.set(sessionKey(id),{expires:now()+sessionMs,sockets:new Set()});
      return {id};
    },
    // A page on another port of this host can add cookies, so several values may arrive.
    find(ids){
      for(const id of ids){
        const key=sessionKey(id),session=sessions.get(key);
        if(!session)continue;
        if(session.expires<=now()){end(key);continue;}
        return {key,session};
      }
      return null;
    },
    active(key){const session=sessions.get(key);if(session&&session.expires<=now())end(key);return sessions.has(key);},
    logout:end,
    sessionMs
  };
}
