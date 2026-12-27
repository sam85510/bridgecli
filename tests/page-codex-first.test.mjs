import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import {launchChrome} from './lib/cdp.mjs';
import {defaultState,startFakeApi} from './lib/fakeapi.mjs';
import {sleep} from './lib/instance.mjs';
test('首句送出、授權、回到原視窗核對收件、完成三種版面',async()=>{
 const browser=await launchChrome();
 try{
  for(const width of [375,1024,1600]){
   const state=defaultState();
   state.caps.accounts.push({id:'X',label:'Codex',provider:'codex',canLaunch:true});
   state.list=Array.from({length:6},(_,i)=>({...state.list[0],key:state.list[0].key.slice(0,-1)+i,title:'測試對話 '+i}));
   state.onNew=()=>({name:'first'});
   const api=await startFakeApi(state);
   const page=await browser.newPage({width,height:812,mobile:width===375});
   async function shot(id){
    if(process.env.FIRST_SHOTS) fs.writeFileSync(process.env.FIRST_SHOTS+'/'+id+width+'.png',Buffer.from((await page.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
   }
   try {
    await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`const real=window.fetch.bind(window);window.fetch=(url,opts)=>String(url).includes('/api/pend/screen')?Promise.resolve(Response.json({text:'Do you trust this folder?\\n› 1. Yes\\n  2. No'})):real(url,opts)`});
    await page.goto(api.url);
    await page.waitFor('document.querySelectorAll(".item").length>=6');
    await page.tap('#plus');
    await page.waitFor('document.querySelector("#whoTgs [data-a=X]")');
    await sleep(320);
    await page.tap('#whoTgs [data-a=X]');
    await sleep(260);
    await page.eval("document.querySelector('#newText').value='只回收到'");
    await page.tap('#goNew');
    await page.waitFor("NEWJOB?.name==='first'");
    const update=async x=>{state.pending=[{name:'first',first:true,at:Date.now(),...x}];await page.eval('refresh()');await sleep(360)};
    await update({state:'正在送出第一句'});
    assert.equal(await page.eval("$('#nbMsg').textContent"),'正在送出第一句');
    await update({state:'確認設定',ask:true,setup:true});
    await page.waitFor("$('#pendSheet').classList.contains('show') && $('#pendScreen').textContent.includes('Do you trust')");
    await shot('question');
    assert.equal(state.calls.filter(x=>x.path==='/api/pend/key').length,0);
    await page.tap('#pendSheet [data-pk="down"]');
    await page.waitFor("!!PENDNAME");await sleep(280);
    assert.equal(state.calls.filter(x=>x.path==='/api/pend/key').length,1);
    await update({state:'正在確認 Codex 已收到第一句'});
    await page.waitFor("!PENDNAME && $('#nbMsg').textContent.includes('確認 Codex')");
    await shot('sending');
    assert.equal(await page.eval("document.documentElement.scrollWidth<=innerWidth"),true);
    await update({state:'好了',key:state.list[0].key});
    await page.waitFor("!NEWJOB && !!CUR");
    assert.deepEqual(page.errors,[]);
   }finally{await page.close();await api.close()}
  }
 }finally{await browser.close()}
});

test('手機關掉要求確認的測試窗保留文字、解除新增鎖定，遲到的收件會清掉核對提示',async()=>{
 const browser=await launchChrome(),state=defaultState();
 const api=await startFakeApi(state);
 const page=await browser.newPage({width:375,height:812,mobile:true});
 try {
  await page.send('Page.addScriptToEvaluateOnNewDocument',{source:`window.confirm=()=>true;const real=window.fetch.bind(window);window.fetch=(url,opts)=>String(url).includes('/api/pend/')?Promise.resolve(Response.json({ok:true,text:'Do you trust this folder?'})):real(url,opts)`});
  await page.goto(api.url);
  await page.waitFor('document.querySelectorAll(".item").length>0');
  await page.eval(`NEWJOB={name:'own',text:'保留首句',at:Date.now(),visit:chatVisit};$('#goNew').disabled=true;pendOpen('own')`);
  await sleep(400);
  await page.tap('#pendKill');
  await page.waitFor("!PENDNAME && !NEWJOB && !$('#goNew').disabled");
  assert.equal(await page.eval("$('#newText').value"),'保留首句');
  state.pending=[{name:'late',first:true,state:'還沒收到 Codex 的收件紀錄',review:true}];
  await page.eval("NEWJOB={name:'late',at:Date.now(),visit:chatVisit};refresh()");
  await page.waitFor(`!NEWJOB && $('#newbar').hidden && document.querySelector('[data-pend="late"]')!==null`);
  state.pending=[{name:'late',state:'好了'}];
  await page.eval('refresh()');
  await page.waitFor(`!document.querySelector('[data-pend="late"]')`);
  assert.deepEqual(page.errors,[]);
 }finally {await page.close();await api.close();await browser.close()}
});
