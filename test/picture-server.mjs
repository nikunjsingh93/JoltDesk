// A mock model server that answers a chat message with a picture, like the user's image server.
import {createServer} from 'node:http';
import {crc32,deflateSync} from 'node:zlib';
export const GOOD='0123456789abcdef0123456789abcdef',MISSING='f'.repeat(32),REDIRECT='a'.repeat(32),HTML='b'.repeat(32),FAKE='c'.repeat(32),HUGE='d'.repeat(32),ENDLESS='e'.repeat(32);
export function png(width=1248,height=832){
  const chunk=(type,data)=>{const body=Buffer.concat([Buffer.from(type),data]),out=Buffer.alloc(body.length+8);out.writeUInt32BE(data.length,0);body.copy(out,4);out.writeUInt32BE(crc32(body),body.length+4);return out;};
  const head=Buffer.alloc(13);head.writeUInt32BE(width,0);head.writeUInt32BE(height,4);head[8]=8;head[9]=2;
  const rows=Buffer.alloc((width*3+1)*height);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){const at=y*(width*3+1)+1+x*3;rows[at]=x*255/width;rows[at+1]=y*255/height;rows[at+2]=150;}
  return Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',head),chunk('IDAT',deflateSync(rows)),chunk('IEND',Buffer.alloc(0))]);
}
export async function pictureServer(){
  const picture=png(),requests=[],images=[];
  const state={answer:null,wait:0,tail:null,progress:null,picture};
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
    if(req.url!=='/v1/chat/completions')return res.writeHead(404,{'Content-Type':'application/json'}).end('{}');
    requests.push(JSON.parse(raw));
    res.writeHead(200,{'Content-Type':'text/event-stream'});
    const send=(delta,finish_reason=null)=>res.write('data: '+JSON.stringify({id:'c1',object:'chat.completion.chunk',created:1,model:'a16',choices:[{index:0,delta,finish_reason}]})+'\n\n');
    send({role:'assistant',reasoning_content:'Making the picture.\n'});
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
  state.answer=link(GOOD);
  return {origin,url:origin+'/v1',state,requests,images,link,close:()=>{http.close();http.closeAllConnections();}};
}
