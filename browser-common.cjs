// Shared by the desktop browser (browser-pane.cjs) and the hosted one (hosted-browser.mjs).
const HOME=process.env.BOLT_BROWSER_HOME||'https://duckduckgo.com/';
const MAX_LOG=100;
// Keeps what the page printed and what failed to load, for the agent's console tool.
function record(tab,level,text,source='',line=0){
  tab.log.push({level,text:String(text).slice(0,600),source:String(source||'').slice(-160),line:Number(line)||0});
  if(tab.log.length>MAX_LOG)tab.log.shift();
}

function normalizeAddress(input){
  const text=String(input||'').trim();
  if(!text)return HOME;
  if(/^about:blank$/i.test(text))return 'about:blank';
  if(/^https?:\/\//i.test(text))return new URL(text).href;
  if(/^[a-z][\w+.-]*:/i.test(text)&&!/^(localhost|[\w.-]+):\d+/i.test(text))throw new Error('The browser opens HTTP and HTTPS pages.');
  if(!/\s/.test(text)&&/^(localhost|\[[\da-f:]+\]|[\w-]+(\.[\w-]+)+)(:\d+)?([/?#].*)?$/i.test(text)){
    const local=/^(localhost|127\.|10\.|192\.168\.|\[)/i.test(text)||/^[\d.]+:\d+/.test(text);
    return new URL((local?'http://':'https://')+text).href;
  }
  const search=new URL('https://duckduckgo.com/');
  search.searchParams.set('q',text);
  return search.href;
}

// Runs in an isolated world so page scripts cannot alter the extraction code.
function readDocument(max){
  const clean=(text,limit)=>String(text||'').replace(/\s+/g,' ').trim().slice(0,limit);
  const root=document.querySelector('main,article,[role="main"]')||document.body;
  const text=String(root?.innerText||'').split('\n').map(line=>clean(line,2500)).filter(Boolean).join('\n').slice(0,max);
  const links=[];const seen=new Set();
  for(const anchor of (root||document).querySelectorAll('a[href]')){
    const url=anchor.href,title=clean(anchor.innerText||anchor.textContent,160);
    if(!/^https?:/i.test(url)||!title||seen.has(url))continue;
    seen.add(url);links.push({url,title});
    if(links.length===15)break;
  }
  return {url:location.href,title:clean(document.title,200)||location.hostname||location.href,text,links};
}

module.exports={HOME,record,normalizeAddress,readDocument};
