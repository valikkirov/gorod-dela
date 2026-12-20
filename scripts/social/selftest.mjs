import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { GitJournal, seedLegacy, STATE_REF } from './journal.mjs';
import { runPublisher, createSender } from './publish.mjs';

const legacy = { old: { tg: { at: '2026-12-01T00:00:00Z', result: [12] },
  vk: { at: '2026-12-01T00:00:00Z', result: 'https://vk.ru/wall-12_34' } } };
const config = { telegram: { chat: -55, threads: { default: 7 } }, vk: { group: 'synthetic' } };
const now = '2026-12-19';
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore','pipe','pipe'] }).trim();
function fixture(t, { init = true, date = now, approved = true, images = '', text = 'Synthetic post' } = {}) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'social-v1-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const remote = path.join(temp, 'remote.git'), root = path.join(temp, 'work');
  git(temp, 'init', '--bare', remote);
  fs.mkdirSync(root); git(root, 'init', '-b', 'main'); git(root, 'remote', 'add', 'origin', remote);
  fs.mkdirSync(path.join(root, 'social', 'queue'), { recursive: true });
  fs.mkdirSync(path.join(root, 'social', 'img'), { recursive: true });
  fs.writeFileSync(path.join(root, 'social', 'published.json'), JSON.stringify(legacy));
  fs.writeFileSync(path.join(root, 'social', 'queue', 'old.md'), 'historical file, must never send again');
  fs.writeFileSync(path.join(root, 'social', 'queue', 'new.md'),
    '---\nid: demo\ndate: ' + date + '\nchannels: tg, vk\napproved: ' + approved + '\n' +
    (images ? 'images: ' + images + '\n' : '') + '---\n## tg\n' + text + '\n## vk\nSynthetic VK\n');
  git(root, 'add', '.'); git(root, '-c', 'user.name=QA', '-c', 'user.email=qa@example.invalid', 'commit', '-m', 'fixture');
  git(root, 'push', 'origin', 'main');
  const journal = new GitJournal(root, legacy);
  if (init) journal.init();
  const sent = [], logs = [];
  const sender = { requireToken() {}, async send(item) {
    sent.push(item.ch);
    return item.ch === 'tg' ? [42] : 'https://vk.ru/wall-12_99';
  } };
  const run = opts => runPublisher({ root, legacy, config, journal, snapshot: journal.read(), sender,
    now, log: s => logs.push(s), ...opts });
  return { root, remote, temp, journal, sent, logs, sender, run };
}
test('legacy seed is exact; missing journal cannot publish; never reinitialise', t => {
  const f = fixture(t, { init: false });
  assert.throws(() => f.journal.read(), /STOP/);
  f.journal.init();
  assert.deepEqual(f.journal.read().state, seedLegacy(legacy));
  assert.throws(() => f.journal.init(), /уже существует/);
});
test('dry-run with no token/network; no Git mutations; frozen legacy skipped', async t => {
  const f = fixture(t);
  const before = f.journal.read();
  assert.equal(await f.run({ dry: true, sender: { requireToken() { assert.fail('token needed'); }, send() { assert.fail('network'); } } }), 0);
  assert.equal(f.logs.filter(s => s.startsWith('План: ')).length, 2);
  assert.deepEqual(f.journal.read(), before);
});
test('both channels complete, repeat and filename rename do not resend', async t => {
  const f = fixture(t);
  assert.equal(await f.run(), 0); assert.deepEqual(f.sent, ['tg','vk']);
  assert.equal(f.journal.read().state.entries['demo:tg'].status, 'published');
  fs.renameSync(path.join(f.root,'social/queue/new.md'), path.join(f.root,'social/queue/renamed.md'));
  assert.equal(await f.run(), 0); assert.deepEqual(f.sent, ['tg','vk']);
  assert.equal(git(f.root, 'rev-list', '--count', f.journal.read().sha), '5');
});
test('manual selection sends one channel only; future, draft, old auto backlog are skipped', async t => {
  const f = fixture(t, { date: '2026-12-18' });
  await f.run(); assert.deepEqual(f.sent, []);
  await f.run({ postId: 'demo', channel: 'vk' }); assert.deepEqual(f.sent, ['vk']);
  await f.run(); assert.deepEqual(f.sent, ['vk']);
  const file = path.join(f.root,'social/queue/new.md');
  fs.writeFileSync(file, fs.readFileSync(file,'utf8').replace('approved: true','approved: false'));
  await assert.rejects(f.run({ postId: 'demo', channel: 'tg' }), /не утверждён/);
  fs.writeFileSync(file, fs.readFileSync(file,'utf8').replace('approved: false','approved: true').replace('date: 2026-12-18','date: 2026-12-20'));
  await assert.rejects(f.run({ postId: 'demo', channel: 'tg' }), /ещё не наступила/);
});
test('invalid dates, duplicate IDs, unsupported media and destination block before sends', async t => {
  const f = fixture(t);
  const file = path.join(f.root,'social/queue/new.md'), source = fs.readFileSync(file,'utf8');
  fs.writeFileSync(file, source.replace(now,'2026-02-30'));
  await assert.rejects(f.run(), /Недопустимая дата/);
  fs.writeFileSync(file, source);
  const duplicate = path.join(f.root,'social/queue/duplicate.md');
  fs.writeFileSync(duplicate, source); await assert.rejects(f.run(), /уникальный/); fs.unlinkSync(duplicate);
  fs.writeFileSync(file, source.replace('approved: true','approved: true\nimages: a.jpg, b.jpg'));
  await assert.rejects(f.run(), /одно JPG/);
  fs.writeFileSync(file, source.replace('approved: true','approved: true\nthread: bad'));
  await assert.rejects(f.run(), /Неизвестная тема/);
  assert.deepEqual(f.sent, []);
});
test('missing token preflight does not write intent', async t => {
  const f = fixture(t), before = f.journal.read();
  await assert.rejects(f.run({ sender: createSender({}) }), /Нет ключа/);
  assert.deepEqual(f.journal.read(), before);
});
test('Git push denied before API: no send and unchanged remote', async t => {
  const f = fixture(t), before = f.journal.read();
  const hook = path.join(f.remote,'hooks','pre-receive');
  fs.writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  await assert.rejects(f.run(), /STOP/);
  assert.deepEqual(f.sent, []); assert.deepEqual(f.journal.read(), before);
});
test('loss of Git push response after storing intent: no send and next run HOLD', async t => {
  const f = fixture(t);
  const gitCall = f.journal.git.bind(f.journal);
  f.journal.git = (args, input) => { const r = gitCall(args,input); if (args[0] === 'push') throw new Error('lost response'); return r; };
  await assert.rejects(f.run(), /lost response/); assert.deepEqual(f.sent, []);
  f.journal.git = gitCall;
  assert.equal(f.journal.read().state.entries['demo:tg'].status, 'intent');
  assert.equal(await f.run(),1); assert.deepEqual(f.sent,[]);
});
test('server accepted but response lost: blocks both targets; manual confirmed ID then only VK', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ sender: { requireToken() {}, async send(item) {
    f.sent.push(item.ch); throw new Error('lost response');
  } } }), /lost response/);
  assert.deepEqual(f.sent,['tg']); assert.equal(await f.run(),1);
  const row = f.journal.read().state.entries['demo:tg'];
  assert.throws(() => f.journal.resolve('demo','tg','bad','published',[42]), /не совпадает/);
  f.journal.resolve('demo','tg',row.attempt,'published',[42]);
  await f.run(); assert.deepEqual(f.sent,['tg','vk']);
});
test('server response success but Git confirmation refused: pending preserves stop; no resend', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ sender: { requireToken() {}, async send(item) {
    f.sent.push(item.ch);
    fs.writeFileSync(path.join(f.remote,'hooks','pre-receive'), '#!/bin/sh\nexit 1\n', { mode: 0o755 });
    return [42];
  } } }), /STOP/);
  assert.equal(f.journal.read().state.entries['demo:tg'].status,'intent');
  assert.equal(await f.run(),1); assert.deepEqual(f.sent,['tg']);
});
test('confirmed absent: never autoretry; explicit same digest only', async t => {
  const f = fixture(t);
  await assert.rejects(f.run({ postId:'demo', channel:'tg', sender: { requireToken() {}, async send() { throw Error('loss'); } } }),/loss/);
  const row = f.journal.read().state.entries['demo:tg'];
  f.journal.resolve('demo','tg',row.attempt,'confirmed-absent');
  await f.run(); assert.deepEqual(f.sent,['vk']);
  const file = path.join(f.root,'social/queue/new.md'), original = fs.readFileSync(file,'utf8');
  fs.writeFileSync(file,original.replace('Synthetic post','Edited'));
  await assert.rejects(f.run({ postId:'demo', channel:'tg' }),/изменённого/);
  fs.writeFileSync(file,original); await f.run({ postId:'demo', channel:'tg' });
  assert.deepEqual(f.sent,['vk','tg']);
});
test('two actual Git writers: only one obtains intent', async t => {
  const f = fixture(t);
  const second = path.join(f.temp,'second');
  git(f.temp, 'clone', '-b','main',f.remote,second);
  const j2 = new GitJournal(second,legacy), s1=f.journal.read(), s2=j2.read();
  const moduleUrl = new URL('./journal.mjs',import.meta.url).href;
  const code = 'import {GitJournal} from '+JSON.stringify(moduleUrl)+';const [cwd,legacy,snapshot]=JSON.parse(process.argv[1]);try{new GitJournal(cwd,legacy).begin(snapshot,"demo","tg","a".repeat(64),false);process.exit(0)}catch{process.exit(1)}';
  function compete(cwd,snapshot) { return new Promise((resolve,reject) => {
    const child=spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify([cwd,legacy,snapshot])],{stdio:'ignore'});
    child.on('error',reject); child.on('exit',resolve);
  }); }
  const result=await Promise.all([compete(f.root,s1),compete(second,s2)]);
  assert.deepEqual(result.sort(),[0,1]); assert.equal(await f.run(),1);
});
test('executor killed after durable intent; fresh clone sees pending and stops', async t => {
  const f = fixture(t), moduleUrl=new URL('./journal.mjs',import.meta.url).href;
  const code='import {GitJournal} from '+JSON.stringify(moduleUrl)+';const [cwd,legacy]=JSON.parse(process.argv[1]);const j=new GitJournal(cwd,legacy);j.begin(j.read(),"demo","tg","b".repeat(64),false);process.kill(process.pid,"SIGKILL")';
  const signal=await new Promise((resolve,reject)=>{const p=spawn(process.execPath,['--input-type=module','-e',code,JSON.stringify([f.root,legacy])],{stdio:'ignore'});p.on('error',reject);p.on('exit',(_,s)=>resolve(s));});
  assert.equal(signal,'SIGKILL');
  const fresh=path.join(f.temp,'fresh');git(f.temp,'clone','-b','main',f.remote,fresh);
  const j=new GitJournal(fresh,legacy);
  assert.equal(j.read().state.entries['demo:tg'].status,'intent');
  assert.equal(await f.run({ root:fresh,journal:j,snapshot:j.read() }),1);assert.deepEqual(f.sent,[]);
});
test('API adapters: one Telegram request, one visible VK wall.post; no retry on lost response', async t => {
  const seen=[];
  const fetchImpl=async url=>{
    const method=url.split('/').at(-1); seen.push(method);
    if(method==='sendMessage'||method==='sendPhoto') return {ok:true,json:async()=>({ok:true,result:{chat:{id:-55},message_id:42}})};
    if(method==='groups.getById') return {ok:true,json:async()=>({response:{groups:[{id:12,screen_name:'synthetic'}]}})};
    if(method==='wall.post') return {ok:true,json:async()=>({response:{post_id:99}})};
    assert.fail('unexpected method '+method);
  };
  const sender=createSender({tgToken:'dummy',vkToken:'dummy',fetchImpl});
  assert.deepEqual(await sender.send({ch:'tg',text:'synthetic',destination:{chat:-55,thread:7},media:null}),[42]);
  assert.equal(await sender.send({ch:'vk',text:'synthetic',destination:{group:'synthetic'},media:null}),'https://vk.ru/wall-12_99');
  assert.deepEqual(seen,['sendMessage','groups.getById','wall.post']);
  let attempts=0;
  const lost=createSender({tgToken:'dummy',fetchImpl:async()=>{attempts++;throw Error('dummy secret URL');}});
  await assert.rejects(lost.send({ch:'tg',text:'synthetic',destination:{chat:-55,thread:7},media:null}),/не подтверждён/);
  assert.equal(attempts,1);
});
test('one-photo Telegram and VK fallback (only explicit code 27 before upload)', async () => {
  const methods=[];
  const response = body => ({ok:true,json:async()=>body});
  const sender=createSender({tgToken:'dummy',vkToken:'dummy',fetchImpl:async (url,options)=>{
    const method=url.split('/').at(-1); methods.push(method);
    if(method==='sendPhoto') {assert.equal(options.body.get('caption'),'text');return response({ok:true,result:{chat:{id:-55},message_id:5}});}
    if(method==='groups.getById') return response({response:{groups:[{id:12,screen_name:'synthetic'}]}});
    if(method==='photos.getWallUploadServer') return response({error:{error_code:27}});
    if(method==='photos.getMessagesUploadServer') return response({response:{upload_url:'https://synthetic.invalid/upload'}});
    if(method==='upload') return response({photo:'synthetic',server:1,hash:'hash'});
    if(method==='photos.saveMessagesPhoto') return response({response:[{owner_id:-12,id:42}]});
    if(method==='wall.post'){assert.equal(options.body.get('attachments'),'photo-12_42');return response({response:{post_id:9}});}
    if(method==='wall.getById'){
      assert.equal(options.body.get('posts'),'-12_9');
      return response({response:{items:[{owner_id:-12,id:9,text:'text',
        attachments:[{type:'photo',photo:{owner_id:-12,id:42}}]}]}});
    }
    assert.fail(method);
  }});
  const media={name:'pic.jpg',bytes:Buffer.from('synthetic'),type:'image/jpeg'};
  await sender.send({ch:'tg',text:'text',destination:{chat:-55,thread:7},media});
  await sender.send({ch:'vk',text:'text',destination:{group:'synthetic'},media});
  assert.deepEqual(methods,['sendPhoto','groups.getById','photos.getWallUploadServer','photos.getMessagesUploadServer','upload','photos.saveMessagesPhoto','wall.post','wall.getById']);
});

function vkPhotoMock({ read = post => ({response:{items:[post]}}) } = {}) {
  const calls = [];
  let persisted;
  const sender = createSender({vkToken:'dummy',fetchImpl:async (url,options)=>{
    const method=url.split('/').at(-1); calls.push(method);
    const response=body=>({ok:true,json:async()=>body});
    if(method==='groups.getById') return response({response:{groups:[{id:12,screen_name:'synthetic'}]}});
    if(method==='photos.getWallUploadServer') return response({response:{upload_url:'https://synthetic.invalid/upload'}});
    if(method==='upload') return response({photo:'synthetic',server:1,hash:'hash'});
    if(method==='photos.saveWallPhoto') return response({response:[{owner_id:123,id:42,access_key:'synthetic-private-key'}]});
    if(method==='wall.post'){
      assert.equal(options.body.get('owner_id'),'-12');
      assert.equal(options.body.get('attachments'),'photo123_42_synthetic-private-key');
      persisted={owner_id:-12,id:9,text:options.body.get('message'),
        attachments:[{type:'photo',photo:{owner_id:123,id:42}}]};
      return response({response:{post_id:9}});
    }
    if(method==='wall.getById'){
      assert.equal(options.body.get('posts'),'-12_9');
      assert.equal(options.body.get('extended'),'0');
      return response(read(persisted));
    }
    assert.fail(method);
  }});
  return { sender,calls };
}
const vkMediaItem=()=>({ch:'vk',text:'Synthetic VK',destination:{group:'synthetic'},
  media:{name:'pic.jpg',bytes:Buffer.from('synthetic'),type:'image/jpeg'}});
const vkPhotoCalls=['groups.getById','photos.getWallUploadServer','upload','photos.saveWallPhoto','wall.post','wall.getById'];

test('VK wall image: exact owner, post ID, text and photo verified once', async ()=>{
  const {sender,calls}=vkPhotoMock();
  assert.equal(await sender.send(vkMediaItem()),'https://vk.ru/wall-12_9');
  assert.deepEqual(calls,vkPhotoCalls);
});
test('VK readback: legacy array accepted only after the same checks', async ()=>{
  const {sender,calls}=vkPhotoMock({read:post=>({response:[post]})});
  assert.equal(await sender.send(vkMediaItem()),'https://vk.ru/wall-12_9');
  assert.deepEqual(calls,vkPhotoCalls);
});
test('VK readback: photo missing, wrong or duplicated; wrong post/text; bad response all STOP', async t=>{
  const cases=[
    ['missing attachments',p=>({...p,attachments:undefined})],
    ['empty attachments',p=>({...p,attachments:[]})],
    ['wrong owner of photo',p=>({...p,attachments:[{type:'photo',photo:{owner_id:444,id:42}}]})],
    ['wrong photo ID',p=>({...p,attachments:[{type:'photo',photo:{owner_id:123,id:43}}]})],
    ['wrong attachment type',p=>({...p,attachments:[{type:'link',photo:{owner_id:123,id:42}}]})],
    ['extra photo',p=>({...p,attachments:[...p.attachments,...p.attachments]})],
    ['wrong post owner',p=>({...p,owner_id:-13})],
    ['wrong post ID',p=>({...p,id:10})],
    ['wrong text',p=>({...p,text:'changed'})],
    ['deleted post',p=>({...p,is_deleted:true})],
    ['null post',()=>null],
  ];
  for(const [name,modify] of cases) await t.test(name,async ()=>{
    const {sender,calls}=vkPhotoMock({read:p=>({response:{items:[modify(p)]}})});
    await assert.rejects(sender.send(vkMediaItem()),e=>{
      assert.match(e.message,/STOP: VK.*https:\/\/vk\.ru\/wall-12_9/);
      assert.doesNotMatch(e.message,/synthetic-private-key|dummy/);
      return true;
    });
    assert.deepEqual(calls,vkPhotoCalls);
  });
  for(const [name,read] of [
    ['empty items',()=>({response:{items:[]}})],
    ['unknown response shape',()=>({response:{data:[]}})],
    ['ambiguous several posts',p=>({response:{items:[p,p]}})],
    ['API 27 permission denial',()=>({error:{error_code:27,error_msg:'dummy synthetic-private-key'}})],
    ['read network lost',()=>{throw Error('dummy synthetic-private-key');}]
  ]) await t.test(name,async ()=>{
    const {sender,calls}=vkPhotoMock({read});
    await assert.rejects(sender.send(vkMediaItem()),e=>{
      assert.match(e.message,/STOP: VK.*https:\/\/vk\.ru\/wall-12_9/);
      assert.doesNotMatch(e.message,/synthetic-private-key|dummy/);
      return true;
    });
    assert.deepEqual(calls,vkPhotoCalls);
  });
});
test('VK image missing after post ID: durable intent remains and blocks all reruns', async t=>{
  const f=fixture(t,{images:'pic.jpg'});
  fs.writeFileSync(path.join(f.root,'social/img/pic.jpg'),'synthetic');
  const {sender,calls}=vkPhotoMock({read:p=>({response:{items:[{...p,attachments:[]}]}})});
  await assert.rejects(f.run({sender,postId:'demo',channel:'vk'}),/ожидаемое фото отсутствует/);
  const pending=f.journal.read();
  assert.equal(pending.state.entries['demo:vk'].status,'intent');
  assert.equal(pending.state.entries['demo:tg'],undefined);
  assert.equal(await f.run({sender,postId:'demo',channel:'vk'}),1);
  assert.equal(await f.run({sender,postId:'demo',channel:'tg'}),1);
  assert.equal(await f.run({sender}),1);
  assert.deepEqual(f.journal.read(),pending);
  assert.deepEqual(calls,vkPhotoCalls);
  // Operator adds the picture manually and confirms the EXISTING post, never confirmed-absent.
  f.journal.resolve('demo','vk',pending.state.entries['demo:vk'].attempt,'published','https://vk.ru/wall-12_9');
  assert.equal(await f.run({sender,postId:'demo',channel:'vk'}),0);
  assert.deepEqual(calls,vkPhotoCalls);
});
test('VK verified readback: journal confirms only once and no subsequent send', async t=>{
  const f=fixture(t,{images:'pic.jpg'});
  fs.writeFileSync(path.join(f.root,'social/img/pic.jpg'),'synthetic');
  const {sender,calls}=vkPhotoMock();
  assert.equal(await f.run({sender,postId:'demo',channel:'vk'}),0);
  const published=f.journal.read();
  assert.equal(published.state.entries['demo:vk'].status,'published');
  assert.equal(published.state.entries['demo:vk'].result,'https://vk.ru/wall-12_9');
  assert.equal(await f.run({sender,postId:'demo',channel:'vk'}),0);
  assert.deepEqual(f.journal.read(),published);
  assert.deepEqual(calls,vkPhotoCalls);
});

test('CLI: empty manual selector, disabled/pilot schedule and non-main publish never reach Git/API', () => {
  const env = { ...process.env, GITHUB_ACTIONS:'true', GITHUB_REF:'refs/heads/main',
    GITHUB_EVENT_NAME:'workflow_dispatch', SOCIAL_PUBLISH_MODE:'pilot',
    TG_BOT_TOKEN:'', VK_TOKEN:'', GITHUB_STEP_SUMMARY:'' };
  const cases = [
    { args:['publish','',''], extra:{}, expect:/Неверный режим запуска/ },
    { args:['publish','demo',''], extra:{}, expect:/Неверный режим запуска/ },
    { args:['publish'], extra:{GITHUB_EVENT_NAME:'schedule'}, expect:/Неверный режим запуска/ },
    { args:['publish','demo','tg'], extra:{SOCIAL_PUBLISH_MODE:''}, expect:/не разрешена/ },
    { args:['publish','demo','tg'], extra:{GITHUB_REF:'refs/heads/feature'}, expect:/не разрешена/ },
  ];
  for (const item of cases) {
    const r = spawnSync(process.execPath, [new URL('./publish.mjs',import.meta.url).pathname,...item.args],
      {env:{...env,...item.extra},encoding:'utf8'});
    assert.equal(r.status,1); assert.match(r.stdout,item.expect);
  }
});

test('successful confirmation push but lost acknowledgement: fresh read prevents resend', async t => {
  const f=fixture(t);
  const gitCall=f.journal.git.bind(f.journal);
  let pushes=0;
  f.journal.git=(args,input)=>{
    const result=gitCall(args,input);
    if(args[0]==='push' && ++pushes===2) throw Error('lost acknowledgement');
    return result;
  };
  await assert.rejects(f.run({postId:'demo',channel:'tg'}),/lost acknowledgement/);
  f.journal.git=gitCall;
  assert.equal(f.journal.read().state.entries['demo:tg'].status,'published');
  await f.run({postId:'demo',channel:'tg'});
  assert.deepEqual(f.sent,['tg']);
});
test('stale checkout and refusal after intent: no API call; intent remains pending', async t => {
  const f=fixture(t);
  f.journal.assertCurrentMain();
  const other=path.join(f.temp,'other');
  git(f.temp,'clone','-b','main',f.remote,other);
  let checks=0;
  await assert.rejects(f.run({beforeSend:()=>{
    if(++checks===2) {
      git(other,'-c','user.name=QA','-c','user.email=qa@example.invalid','commit','--allow-empty','-m','new main');
      git(other,'push','origin','main');
    }
    f.journal.assertCurrentMain();
  }}),/текущим main/);
  assert.deepEqual(f.sent,[]);
  assert.equal(f.journal.read().state.entries['demo:tg'].status,'intent');
});
