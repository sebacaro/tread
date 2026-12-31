import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

test('tracker removes invitation before startup and preserves moderation, routing hash and attribution', () => {
  const storage=new Map(); let cleaned;
  const fragment=new URLSearchParams({pt_invite:'signed',pt_moderator:'moderator',pt_session:'session',pt_hash:'/screen?tab=1'});
  runInNewContext(readFileSync(new URL('../public/tracker.js',import.meta.url),'utf8'),{
    document:{currentScript:{dataset:{projectId:'project'}},readyState:'loading',addEventListener(){},cookie:''},
    window:{addEventListener(){}}, URLSearchParams,
    location:{hash:'#'+fragment.toString(),pathname:'/prototype',search:'?ref=team&return_to=https%3A%2F%2Fresearch.test'},
    history:{state:null,replaceState:(_state,_title,url)=>{cleaned=url;}},
    sessionStorage:{getItem:k=>storage.get(k),setItem:(k,v)=>storage.set(k,v)},
    localStorage:{getItem:()=>null},
  });
  assert.equal(storage.get('pt-invitation:project'),'signed');
  assert.equal(cleaned,'/prototype?ref=team&return_to=https%3A%2F%2Fresearch.test#/screen?tab=1');
  assert.ok(!cleaned.includes('signed'));
});
