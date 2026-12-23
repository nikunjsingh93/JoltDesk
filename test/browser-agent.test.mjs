import test from 'node:test';
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';
import { readableArguments } from '../public/stream-content.mjs';

const {resolveAgentUrl,createBrowserAgent}=createRequire(import.meta.url)('../browser-agent.cjs');
const publicOnly=async url=>{if(/192\.168\./.test(url))throw new Error('This address is outside the public web.');return url;};

test('agent addresses: public pages, local dev servers, and files with permission',async()=>{
  const file=path.resolve('work','agent-url-'+Date.now()+'.html');
  await fs.mkdir(path.dirname(file),{recursive:true});await fs.writeFile(file,'<title>x</title>');
  const resolve=(url,allowFiles=true)=>resolveAgentUrl(url,{allowFiles,checkPublic:publicOnly});
  assert.equal(await resolve('https://example.com/a'),'https://example.com/a');
  assert.equal(await resolve('http://localhost:5173/'),'http://localhost:5173/');
  assert.equal(await resolve('http://127.0.0.1:8080/app'),'http://127.0.0.1:8080/app');
  assert.equal(await resolve(file),pathToFileURL(file).href);
  assert.equal(await resolve(pathToFileURL(file).href),pathToFileURL(file).href);
  await assert.rejects(resolve(file,false),/Read files permission/);
  await assert.rejects(resolve(file+'.missing'),/does not exist/);
  await assert.rejects(resolve('http://192.168.1.1/'),/public web/);
  await assert.rejects(resolve('ftp://example.com'),/web pages and local files/);
  await assert.rejects(resolve('\\\\server\\share\\a.html'),/Network file shares/);
  await assert.rejects(resolve('not a url'),/full URL/);
});

test('streaming tool arguments read as decoded, indented text',()=>{
  const json=JSON.stringify({path:'src/app.js',edits:[{oldText:'const a = 1;\nconst b = 2;',newText:'const a = 3;'},{oldText:'x',newText:'y'}],count:2,flag:true});
  assert.equal(readableArguments(json),[
    'path: src/app.js','edits:','  - oldText: |','      const a = 1;','      const b = 2;','    newText: const a = 3;','  - oldText: x','    newText: y','count: 2','flag: true'
  ].join('\n'));
  // A cut-off stream shows what has arrived so far, with real line breaks.
  assert.equal(readableArguments(json.slice(0,58)),'path: src/app.js\nedits:\n  - oldText: |\n      const a = 1;\n      co');
  assert.equal(readableArguments('{"command":"npm test"}'),'command: npm test');
  assert.equal(readableArguments(''),'');
});

// A page whose captures follow a list: an image, an empty image, or an error. The last entry repeats.
function screenshotPage(captures){
  const calls=[],image=empty=>({isEmpty:()=>empty,getSize:()=>({width:800}),toJPEG:()=>Buffer.from('jpeg')});
  const contents={destroyed:false,isDestroyed:()=>contents.destroyed,getURL:()=>'https://example.com/',getTitle:()=>'Example',
    async capturePage(){calls.push('capture');const next=captures.length>1?captures.shift():captures[0];if(typeof next==='function')return next();if(next==='ok'||next==='empty')return image(next==='empty');throw new Error(next);}};
  const tab={view:{webContents:contents}};
  const agent=createBrowserAgent({getActiveTab:()=>tab,reveal(){},isAttached:()=>true,forceShow:()=>calls.push('forceShow'),
    withWindowShown:async fn=>{calls.push('show');try{return await fn();}finally{calls.push('restore');}}});
  return {calls,contents,shoot:signal=>agent('browser-screenshot',{},signal)};
}
const NO_SURFACE='Current display surface not available for capture';
const picture=Buffer.from('jpeg').toString('base64');

test('a screenshot that is refused or empty goes through both fallbacks',async()=>{
  for(const bad of [NO_SURFACE,'empty']){
    const once=screenshotPage([bad,'ok']);
    assert.equal((await once.shoot()).image,picture);
    assert.deepEqual(once.calls,['capture','forceShow','capture']);
    const hidden=screenshotPage([bad,bad,'ok']);
    assert.equal((await hidden.shoot()).image,picture);
    assert.deepEqual(hidden.calls,['capture','forceShow','capture','show','forceShow','capture','restore']);
  }
});

test('a screenshot that never works reports the last error',async()=>{
  const refused=screenshotPage([NO_SURFACE]);
  await assert.rejects(refused.shoot(),error=>/could not take a screenshot/.test(error.message)&&error.message.includes(NO_SURFACE)&&/Show the JoltDesk window/.test(error.message));
  assert.equal(refused.calls.at(-1),'restore');
  await assert.rejects(screenshotPage(['empty']).shoot(),{message:'The browser could not take a screenshot of this page. Show the JoltDesk window and try again.'});
});

test('a closed tab or a stopped request ends a screenshot at once',async()=>{
  const closed=screenshotPage([()=>{closed.contents.destroyed=true;throw new Error('gone');}]);
  await assert.rejects(closed.shoot(),/tab was closed/);
  assert.deepEqual(closed.calls,['capture']);
  const stop=new AbortController(),stuck=screenshotPage([()=>{setTimeout(()=>stop.abort(new Error('Stopped')),20);return new Promise(()=>{});}]),started=Date.now();
  await assert.rejects(stuck.shoot(stop.signal),/Stopped/);
  assert.ok(Date.now()-started<1500);assert.deepEqual(stuck.calls,['capture']);
});
