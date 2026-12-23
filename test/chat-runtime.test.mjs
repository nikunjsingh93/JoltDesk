import {test} from 'node:test';
import assert from 'node:assert/strict';
import {makeRuntime,reduceBackground} from '../public/chat-runtime.mjs';
const delta=(type,data)=>({type:'message_update',assistantMessageEvent:{type,contentIndex:0,...data}});
// The engine's message_start can already hold the words that the first delta brings again.
const begin=block=>{
  const s=makeRuntime({id:'c'});
  reduceBackground(s,{type:'generation_start',model:'m'},0);
  reduceBackground(s,{type:'message_start',message:{role:'assistant',timestamp:7,content:[block]}},1);
  return s;
};
for(const [kind,field] of [['thinking','thinking'],['text','text']])test(`the first ${kind} word of a streamed reply appears once`,()=>{
  const s=begin({type:kind,[field]:'Bundle'});
  reduceBackground(s,delta(kind+'_delta',{delta:'Bundle'}),2);
  assert.equal(s.streaming.content[0][field],'Bundle');
  reduceBackground(s,delta(kind+'_delta',{delta:' success'}),3);
  assert.equal(s.streaming.content[0][field],'Bundle success');
  assert.equal(s.messages.length,1);assert.equal(s.streaming.timestamp,7);assert.equal(s.streaming.placeholder,false);
});
test('a tool call that message_start already holds still streams and finishes',()=>{
  const s=begin({type:'toolCall',id:'t',name:'write',arguments:{}});
  reduceBackground(s,delta('toolcall_start',{id:'t',toolName:'write'}),2);
  reduceBackground(s,delta('toolcall_delta',{delta:'{"path":'}),3);
  reduceBackground(s,delta('toolcall_delta',{delta:'"a"}'}),4);
  assert.deepEqual(s.streaming.content,[{type:'toolCall',id:'t',name:'write',arguments:{},argumentText:'{"path":"a"}',isStreaming:true}]);
  const toolCall={type:'toolCall',id:'t',name:'write',arguments:{path:'a'}};
  reduceBackground(s,delta('toolcall_end',{toolCall}),5);
  assert.deepEqual(s.streaming.content,[{...toolCall,isStreaming:false}]);
});
