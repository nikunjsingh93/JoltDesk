import { promises as fs } from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
export function safeAttachmentName(name,type=''){
  const ext={'image/png':'.png','image/jpeg':'.jpg','image/webp':'.webp','image/gif':'.gif'}[type]||'';
  const safe=String(name||'').replace(/[\\/]/g,'_').replace(/\.\./g,'_').replace(/[<>:"|?*\x00-\x1f]/g,'_').replace(/[. ]+$/g,'').slice(0,120);
  return safe||`pasted-image-${Date.now()}${ext}`;
}
export async function storeAttachment({cwd,chatId,name,type,data,originalPath}){
  const bytes=Buffer.from(data,'base64');
  if(typeof originalPath==='string'&&path.isAbsolute(originalPath)){
    try{const stat=await fs.stat(originalPath);if(stat.isFile()&&stat.size===bytes.length&&digest(await fs.readFile(originalPath))===digest(bytes))return {path:originalPath,copy:false,bytes};}catch{}
  }
  const dir=path.join(cwd,'attachments',chatId);await fs.mkdir(dir,{recursive:true});
  const target=path.join(dir,`${Date.now()}-${randomUUID()}-${safeAttachmentName(name,type)}`);
  await fs.writeFile(target,bytes,{flag:'wx'});return {path:target,copy:true,bytes};
}
// --- Text files too large to paste into a message ---
const number=value=>Number(value).toLocaleString('en-US');
export const estimateTokens=text=>Math.ceil(text.length/3.5);
// How many tokens of attached text one message may carry: half of what is still free in the context
// window. Without file tools the model cannot read a file in parts, so three quarters of the window;
// the engine compacts a full chat itself. The rest is for instructions, thinking and the reply.
export function attachmentBudget(contextWindow,used=0,canRead=true){
  if(!(contextWindow>0))return 8000;
  if(!canRead)return Math.floor(contextWindow*.75);
  return Math.min(Math.floor(contextWindow/2),Math.max(2000,Math.floor((contextWindow-used)/2)));
}
// Picks the largest files until the rest fit. A file no longer than its note would save nothing.
export function filesToLeaveOut(texts,budget){
  const sizes=texts.map((text,index)=>({index,tokens:estimateTokens(text)})).sort((a,b)=>b.tokens-a.tokens),left=new Set();
  let total=sizes.reduce((sum,file)=>sum+file.tokens,0);
  for(const file of sizes){if(total<=budget||file.tokens<=500)break;left.add(file.index);total-=file.tokens;}
  return left;
}
// Stands in for the content. The preview is cut by characters too, because minified files have huge lines.
export function largeFileNote(text,bytes){
  const lines=text.split('\n');if(lines.length>1&&!lines.at(-1))lines.pop();
  const longest=lines.reduce((max,line)=>Math.max(max,line.length),0);
  const size=bytes>=1e6?`${(bytes/1e6).toFixed(2)} MB`:`${Math.ceil(bytes/1000)} KB`;
  const preview=lines.slice(0,20).join('\n').slice(0,600).replace(/[\uD800-\uDBFF]$/,'');
  return `[The content was left out because this file is too large: ${size}, ${number(lines.length)} line${lines.length===1?'':'s'}, about ${number(estimateTokens(text))} tokens.]
Search it with grep first, then read only the line ranges you need. Never read the whole file. If changes are requested, make targeted edits.${longest>2000?` Some lines are very long (up to ${number(longest)} characters), so search for short, specific text.`:''}
Preview of the start only:
${preview}`;
}
export function tooLargeError(files,contextWindow,budget){
  const names=files.map(file=>`${file.name} (about ${number(estimateTokens(file.text))} tokens)`).join(', ');
  const limit=contextWindow>0?`This model’s context window is ${number(contextWindow)} tokens, and attached text can use up to ${number(budget)}.`:`This model’s context window is unknown, so attached text can use up to ${number(budget)} tokens.`;
  return `Too large to send: ${names}. ${limit} Choose Read files or higher in this chat so the model can read it in parts, or attach less text.`;
}
export function largeFilesNotice(names){
  return names.length===1?`${names[0]} is large, so the model will read it in parts.`:`${names.slice(0,-1).join(', ')} and ${names.at(-1)} are large, so the model will read them in parts.`;
}
export async function archiveAttachments(cwd,chatId,trash){
  const source=path.join(cwd,'attachments',chatId),target=path.join(trash,'attachments');
  try{await fs.cp(source,target,{recursive:true,errorOnExist:true,force:false});await fs.rm(source,{recursive:true});}catch(e){if(e.code!=='ENOENT')throw e;}
}
