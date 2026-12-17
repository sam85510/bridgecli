import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {launchChrome} from './lib/cdp.mjs';
import {startInstance, sleep} from './lib/instance.mjs';
import {resumeController} from '../lib/usage-extra.mjs';

test('快取跨過重置時間，週與五小時各自歸零，舊讀數不能自動送出', async () => {
  const names = ['甲','乙','丙','丁'];
  const inst = await startInstance({noTmux:true, config:({dirs})=>({
    usage:{auto:false,extra:false,sources:names.map(label=>({label,file:path.join(dirs.tmp,label+'.json')}))}
  })});
  let browser;
  try {
    const iso=t=>new Date(t).toISOString();
    const t=Date.now(), soon=t+2500, later=t+3600000, at=iso(t-5000);
    const files=names.map(n=>path.join(inst.dirs.tmp,n+'.json'));
    [[soon,soon],[later,later],[later,soon],[soon,later]].forEach(([w,h],i)=>{
      fs.writeFileSync(files[i],JSON.stringify({at,limits:[
        {kind:'seven_day',percentUsed:100,resetsAt:iso(w)},
        {kind:'five_hour',percentUsed:i===3?27:100,resetsAt:iso(h)}
      ]}));
    });
    const read=async()=> (await inst.get('/api/usage')).json.usage;
    const before=await read();
    assert.equal(before.length,4);
    assert.equal(before[0].five,100);
    // 若重新讀檔，會讀到空陣列。第二次請求必須使用同一批快取。
    for (const f of files) fs.writeFileSync(f,'{"limits":[]}');
    let now=t, meters=before, sent=0;
    const session={key:'T:x',acctLabel:'甲',status:'idle',canType:true,err:'quota',mtime:t,last:'額度用完',kind:'codex'};
    let state;
    const ctrl=resumeController({read:()=>({}),write:s=>state=structuredClone(s),clock:()=>now,
      list:async()=>[session],usage:async()=>meters,send:async()=>{sent++}});
    await ctrl.tick();
    assert.equal(state.records[session.key].reset,soon);
    await sleep(Math.max(0,soon-Date.now()+50));
    meters=await read();now=Date.now();
    assert.deepEqual(meters.map(r=>[r.week,r.weekReset,r.five,r.fiveReset,r.at]),[
      [0,null,0,null,at],[100,iso(later),100,iso(later),at],
      [100,iso(later),0,null,at],[0,null,27,iso(later),at]]);
    await ctrl.tick();assert.equal(sent,0);
    meters=[{...meters[0],at:iso(now)}];await ctrl.tick();assert.equal(sent,1);
    browser=await launchChrome();
    const p=await browser.newPage({width:390,height:844,mobile:true});
    await p.goto('http://127.0.0.1:'+inst.port+'/');
    await p.waitFor("document.querySelectorAll('#usage .u').length===4");
    assert.deepEqual(await p.eval("[...document.querySelectorAll('#usage .u')].map(n=>Number(getComputedStyle(n).opacity))"),[1,.38,.38,1]);
    assert.deepEqual(await p.eval("[...document.querySelectorAll('#utab tr')].map(n=>n.textContent.includes('， 重置'))"),[false,false,false,false]);
    assert.deepEqual(p.errors,[]);
    await p.close();
  } finally {await browser?.close();await inst.stop()}
});
