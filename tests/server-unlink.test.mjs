import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { startInstance, FAKE, sleep } from './lib/instance.mjs';
import { launchChrome } from './lib/cdp.mjs';

const command = path.join(FAKE, 'cli.mjs');
function config({ dirs }) {
  const dir = id => {
    const root = path.join(dirs.tmp, id);
    fs.mkdirSync(path.join(root, 'sessions'), {recursive:true});
    fs.writeFileSync(path.join(root, 'keep'), 'ok');
    return root;
  };
  const extra = (id, label) => ({id, label, home:dir(id)});
  return {
    setup:{wizard:false},
    claude:{defaultAccountId:'B', accounts:['A','B','C'].map(id => ({id,label:'帳'+id,configDir:dir(id),command}))},
    codex:{enabled:true,id:'X',command,home:dir('X'), accounts:[extra('X2','Codex B'), extra('X3','測試用的長名稱帳號')]},
    gemini:{enabled:true,id:'G',command:'/usr/bin/false', accounts:[extra('G2','Gemini B')]},
    usage:{sources:[{label:'帳C',file:'missing'},{label:'帳A',file:'missing'}]},
  };
}
const start = () => startInstance({config,env:({dirs})=>({HOME:dirs.tmp})});
test('解綁只移除指定帳號的登記，保護主帳、排程、登入和對話',async t=>{
  const i=await start(); t.after(()=>i.stop());
  const unlink=(id,label='帳'+id)=>i.post('/api/clis/unlink',{id,label});
  const cfg=()=>JSON.parse(fs.readFileSync(i.files.config));
  const before=cfg();
  for (const id of ['A','unknown']) assert.equal((await unlink(id)).status,400);
  assert.equal((await unlink('C','錯誤名稱')).status,400);
  assert.equal((await i.post('/api/main',{id:'C'})).status,200);
  assert.match((await i.post('/api/clis/unlink-preview',{id:'C',label:'帳C'})).json.details.join(''),/主帳號/);
  await i.post('/api/main',{id:''});
  const sched=path.join(i.dirs.data,'schedules.json');
  fs.writeFileSync(sched,JSON.stringify({schedules:[{acct:'C',enabled:false}],active:[{acct:'C'}]}));
  assert.match((await unlink('C')).json.error,/排程/);
  fs.writeFileSync(sched,JSON.stringify({schedules:[],active:[]}));
  const live=path.join(i.dirs.tmp,'C','sessions','test.json');
  fs.writeFileSync(live,JSON.stringify({sessionId:'test',pid:process.pid}));
  assert.match((await unlink('C')).json.error,/對話/);
  fs.unlinkSync(live);
  const login=await i.post('/api/clilogin',{id:'C'});
  assert.equal(login.status,200,login.text);
  assert.match((await unlink('C')).json.error,/登入/);
  await i.post('/api/clilogin/end',{name:login.json.name});
  assert.deepEqual(cfg(),before);
  for(const [id,label] of [['C','帳C'],['X2','Codex B'],['G2','Gemini B']]){
    const r=await unlink(id,label);
    assert.equal(r.status,200,r.text);
    assert.equal((await unlink(id,label)).status,400);
    assert.equal(fs.readFileSync(path.join(i.dirs.tmp,id,'keep'),'utf8'),'ok');
    assert.ok(!(await i.get('/api/caps')).json.accounts.some(a=>a.id===id));
    assert.notEqual((await i.post('/api/new',{acct:id})).status,200);
  }
  assert.deepEqual(cfg().usage.sources.map(x=>x.label),['帳A']);
  await i.reboot();
  assert.deepEqual((await i.get('/api/clis')).json.list.map(a=>a.id),['A','B','X','G','X3']);
});

test('待設定的帳號也可解除，已啟用帳號不變',async t=>{
  const i=await start(); t.after(()=>i.stop());
  const cfg=()=>JSON.parse(fs.readFileSync(i.files.config));
  const before=cfg().codex.accounts;
  const home=path.join(i.dirs.tmp,'draft');
  fs.mkdirSync(home);
  const entry={id:'draft',label:'待設定',kind:'codex',home};
  fs.writeFileSync(i.files.config,JSON.stringify({...cfg(),setupAccounts:[entry]}));
  await i.reboot();
  assert.equal((await i.post('/api/clis/unlink',entry)).status,200);
  assert.deepEqual(cfg().setupAccounts,[]);
  assert.deepEqual(cfg().codex.accounts,before);
  assert.ok(fs.existsSync(home));
});

test('設定 → 帳號登入，取消與確認解綁',async t=>{
  const browser=await launchChrome(); t.after(()=>browser.close());
  for(const width of [375,1024,390,1440,1600]){
    const i=await start(), p=await browser.newPage({width,height:850,mobile:width<500});
    try {
      const tap=async sel=>{
        await p.eval('document.querySelector('+JSON.stringify(sel)+').scrollIntoView({block:"center"})');
        await sleep(250); await p.tap(sel); await sleep(350);
      };
      await p.goto('http://127.0.0.1:'+i.port+'/');
      await p.waitFor('!!document.querySelector("#viewBtn")');
      await tap('#viewBtn');
      if(width===375){
        await tap('#vNav [data-vsec=acct]');
        await tap('#manageAccounts');
      } else {
        await tap('#vNav [data-vsec=more]');
        await tap('[data-open="loginSheet"]');
      }
      await p.waitFor('!!document.querySelector("[data-unlink]")');
      assert.equal(await p.eval('document.querySelectorAll("[data-unlink]").length'),5);
      assert.equal(await p.eval('document.querySelector("#loginSheet").scrollWidth<=document.querySelector("#loginSheet").clientWidth'),true);
      if(process.env.UNLINK_SHOTS){
        const shot=await p.send('Page.captureScreenshot',{format:'png'});
        fs.writeFileSync(path.join(process.env.UNLINK_SHOTS,width+'.png'),Buffer.from(shot.data,'base64'));
      }
      await p.eval('window.originalConfirm=window.confirm; window.confirm=msg=>{window.question=msg;return false}');
      await tap('[data-unlink="X2"]');
      assert.match(await p.eval('window.question'),/Codex B/);
      assert.ok((await i.get('/api/caps')).json.accounts.some(a=>a.id==='X2'));
      await p.eval('window.confirm=window.originalConfirm');
      await tap('[data-unlink="X2"]');
      await p.waitFor('document.querySelectorAll("[data-unlink]").length===4');
      assert.ok(!(await i.get('/api/caps')).json.accounts.some(a=>a.id==='X2'));
      await tap('#loginSheet [data-back]');
      await tap('#vNav [data-vsec=more]');
      await tap('[data-open="loginSheet"]');
      assert.equal(await p.eval('document.querySelectorAll("[data-unlink]").length'),4);
      await tap('#loginSheet [data-close]');
      assert.deepEqual(p.errors,[]);
    } finally { await p.close(); await i.stop(); }
  }
});

test('一次確認，自動換主帳和同家排程，保留閒置對話及未送訊息，重開不補送',async t=>{
  const i=await start(); t.after(()=>i.stop());
  const f=name=>path.join(i.dirs.data,name+'.json');
  const load=name=>JSON.parse(fs.readFileSync(f(name)));
  const write=(name,data)=>fs.writeFileSync(f(name),JSON.stringify(data));
  const key='B:old';
  fs.writeFileSync(path.join(i.dirs.tmp,'A','.claude.json'),JSON.stringify({oauthAccount:{}}));
  write('queue',{q:{[key]:[{id:'m1',text:'不轉送'}]}});
  write('schedules',{active:[],schedules:[{id:'job',acct:'B',enabled:false,mode:'manual',text:'keep'}]});
  await i.reboot();
  await i.post('/api/main',{id:'B'});
  const file=path.join(i.dirs.tmp,'B','sessions','test.json');
  const set=status=>fs.writeFileSync(file,JSON.stringify({sessionId:'old',pid:process.pid,status,cwd:i.dirs.ws}));
  const req={id:'B',label:'帳B'};
  const before=fs.readFileSync(i.files.config,'utf8');
  const plan=(await i.post('/api/clis/unlink-preview',req)).json.details;
  assert.equal(plan.length,3); assert.match(plan[1],/帳A/);
  assert.equal(fs.readFileSync(i.files.config,'utf8'),before);
  set('busy');
  assert.equal((await i.post('/api/clis/unlink',{...req,plan})).status,400);
  assert.equal(load('schedules').schedules[0].acct,'B');
  set('idle'); await sleep(400);
  const result=await i.post('/api/clis/unlink',{...req,plan});
  assert.equal(result.status,200,result.text);
  assert.ok(fs.existsSync(file));
  assert.equal(load('prefs').mainAccountId,'A');
  assert.equal(JSON.parse(fs.readFileSync(i.files.config)).claude.defaultAccountId,'A');
  assert.deepEqual(load('schedules').schedules[0],{id:'job',acct:'A',enabled:false,mode:'manual',text:'keep'});
  await i.reboot();
  assert.deepEqual((await i.get('/api/clis/unsent')).json.items,[{label:'帳B',text:'不轉送'}]);
  assert.equal((await i.get('/api/caps')).json.mainAccountId,'A');
});
test('同家沒登入時保留排程並暫停',async t=>{
  const i=await start(); t.after(()=>i.stop());
  const f=path.join(i.dirs.data,'schedules.json');
  fs.writeFileSync(f,JSON.stringify({schedules:[{acct:'X2',enabled:true,text:'keep'}],active:[]}));
  const r=await i.post('/api/clis/unlink',{id:'X2',label:'Codex B'});
  assert.equal(r.status,200,r.text);
  assert.deepEqual(JSON.parse(fs.readFileSync(f)).schedules,[{acct:'X',enabled:false,text:'keep'}]);
});

test('確認後排程有變動，保留最新排程和原帳號',async t=>{
  const i=await start();t.after(()=>i.stop());
  const acct={id:'C',label:'帳C'};
  const plan=(await i.post('/api/clis/unlink-preview',acct)).json.details;
  const file=path.join(i.dirs.data,'schedules.json');
  const state={active:[],schedules:[{acct:'C',enabled:true,text:'新排程'}]};
  fs.writeFileSync(file,JSON.stringify(state));
  const r=await i.post('/api/clis/unlink',{...acct,plan});
  assert.equal(r.status,400);
  assert.match(r.json.error,/重新確認/);
  assert.deepEqual(JSON.parse(fs.readFileSync(file)),state);
  assert.ok(JSON.parse(fs.readFileSync(i.files.config)).claude.accounts.some(x=>x.id==='C'));
});
