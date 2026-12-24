// A mock model server that answers a chat message with a picture or a song, like the user's own server.
import {createServer} from 'node:http';
import {crc32,deflateSync} from 'node:zlib';
export const GOOD='0123456789abcdef0123456789abcdef',MISSING='f'.repeat(32),REDIRECT='a'.repeat(32),HTML='b'.repeat(32),FAKE='c'.repeat(32),HUGE='d'.repeat(32),ENDLESS='e'.repeat(32),SECOND='1'.repeat(32),CUT='2'.repeat(32),BROKEN='3'.repeat(32);
// Silence: MPEG-1 layer III frames of 96 bytes and 24 ms each (32 kbps, 48 kHz, mono).
export function mp3(seconds=130){
  const frame=Buffer.alloc(96);frame.set([0xff,0xfb,0x14,0xc4]);
  return Buffer.concat(Array(Math.ceil(seconds/.024)).fill(frame));
}
export function png(width=1248,height=832){
  const chunk=(type,data)=>{const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(body.length+8);out.writeUInt32BE(data.length,0);body.copy(out,4);out.writeUInt32BE(crc32(body),body.length+4);return out;};
  const head=Buffer.alloc(13);head.writeUInt32BE(width,0);head.writeUInt32BE(height,4);head[8]=8;head[9]=2;
  const rows=Buffer.alloc((width*3+1)*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;rows[at]=x*255/width;rows[at+1]=y*255/height;rows[at+2]=150;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
export async function pictureServer(){
  const picture=png(),song=mp3(),requests=[],images=[],songs=[];
  const state={answer:null,wait:0,tail:null,progress:null,first:'Making the picture.\n',hold:null,picture,song};
  const http=createServer(async(req,res)=>{
    let raw='';for await(const chunk of req)raw+=chunk;
    if(req.url==='/v1/models'){res.setHeader('Content-Type','application/json');return res.end(JSON.stringify({data:[{id:'a16',context_length:32000,capabilities:['vision'],input_modalities:['text','image'],architecture:{input_modalities:['text','image']}}]}));}
    const id=/^\/images\/(\w+)\.png$/.exec(req.url)?.[1];
    if(id){
      images.push({url:req.url,authorization:req.headers.authorization});
      if(id===GOOD)return res.writeHead(200,{'Content-Type':'image/png'}).end(picture);
      if(id===REDIRECT)return res.writeHead(302,{Location:`/images/${GOOD}.png`}).end();
      if(id===HTML)return res.writeHead(200,{'Content-Type':'text/html'}).end('<script>1</script>');
      if(id===FAKE)return res.writeHead(200,{'Content-Type':'image/png'}).end('not a picture');
      if(id===HUGE)return res.writeHead(200,{'Content-Type':'image/png','Content-Length':31*1024*1024}).end();
      if(id===ENDLESS){res.writeHead(200,{'Content-Type':'image/png'});const part=Buffer.alloc(1024*1024);const more=()=>{while(!res.destroyed&&res.write(part));};res.on('drain',more);return more();}
      return res.writeHead(404,{'Content-Type':'application/json'}).end('{}');
    }
    const track=/^\/audio\/(\w+)\.mp3$/.exec(req.url)?.[1];
    if(track){
      songs.push({url:req.url,authorization:req.headers.authorization});await state.hold;
      const send=(data,type='audio/mpeg',size=data.length)=>res.writeHead(200,{'Content-Type':type,'Content-Length':size}).end(data);
      if(track===GOOD)return send(song);
      if(track===SECOND)return send(Buffer.concat([Buffer.from('ID3\x04\0\0\0\0\0\0','latin1'),mp3(20)]));
      if(track===REDIRECT)return res.writeHead(302,{Location:`/audio/${GOOD}.mp3`}).end();
      if(track===HTML)return send('<script>1</script>','text/html');
      if(track===FAKE)return send('not a song');
      if(track===BROKEN)return send('ID3 but nothing that can be played');
      if(track===HUGE)return res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Length':31*1024*1024}).end();
      if(track===CUT){res.writeHead(200,{'Content-Type':'audio/mpeg','Content-Length':song.length});return res.write(song.subarray(0,5000),()=>res.destroy());}
      if(track===ENDLESS){res.writeHead(200,{'Content-Type':'audio/mpeg'});const part=Buffer.alloc(1024*1024,0xff);const more=()=>{while(!res.destroyed&&res.write(part));};res.on('drain',more);return more();}
      return res.writeHead(404,{'Content-Type':'application/json'}).end('{}');
    }
    if(req.url!=='/v1/chat/completions')return res.writeHead(404,{'Content-Type':'application/json'}).end('{}');
    requests.push(JSON.parse(raw));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'c1',object:'chat.completion.chunk',created:1,model:'a16',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    send({role:'assistant',reasoning_content:state.first});
    // A test can report the steps itself, one at a time.
    if(state.progress)await state.progress(text=>send({reasoning_content:text}));else send({reasoning_content:'Step 1 of 4\n'});
    for(const end=Date.now()+state.wait;Date.now()<end;){res.write(': waiting\n\n');await new Promise(r=>setTimeout(r,Math.min(5000,end-Date.now())));}
    send({content:state.answer});
    // More text after the picture keeps the reply streaming while it is shown.
    for(const part of state.tail||[]){await new Promise(r=>setTimeout(r,120));send({content:part});}
    send({},'stop');res.end('data: [DONE]\n\n');
  });
  await new Promise(r=>http.listen(0,'127.0.0.1',r));
  const origin='http://127.0.0.1:'+http.address().port;
  const link=(id,host='http://192.0.2.1:9999')=>`![picture](${host}/images/${id}.png)\n\nFLUX.2 Klein, 1248 × 832, 70 s`;
  const songLink=(id,{title='Slow: Night/Train',host='http://192.0.2.1:9999',lyrics=true}={})=>`[song](${host}/audio/${id}.mp3)\n\nACE-Step 1.5, 2:10, 70 s\n\n${title?`**${title}**\n\n`:''}Style: Slow romantic ballad, warm male voice\n\nTempo: 72, D minor${lyrics?'\n\n[Verse 1]  \nThe lamps go by  \nThe rails still sing\n\n[Chorus]  \nSlow, night train':''}`;
  state.answer=link(GOOD);
  return {origin,url:origin+'/v1',state,requests,images,songs,link,songLink,close:()=>{http.close();http.closeAllConnections();}};
}
