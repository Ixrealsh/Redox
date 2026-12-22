import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openKapso, sendText } from '../kapso.mjs';
import { customerReply } from '../whatsapp.mjs';
import { assist } from '../assistant.mjs';
import { createTelegramHandler } from '../telegram.mjs';

const env = { KAPSO_PHONE_NUMBER_ID:'123456789',KAPSO_STATE_FILE:':memory:',KAPSO_API_KEY:'test',KAPSO_WEBHOOK_SECRET:'s'.repeat(32) };
const config = {botSecret:'k'.repeat(32),storeUrl:'https://example.org'};
const from = '233240000000';
const now = Date.now();
function event(id,body='hi',sender=from) {
  return {phone_number_id:env.KAPSO_PHONE_NUMBER_ID,message:{id,from:sender,timestamp:Math.floor(now/1000),type:'text',text:{body},kapso:{direction:'inbound'}}};
}
function post(bot,body,type='received') {
  const raw = Buffer.from(JSON.stringify(body));
  return bot.accept(raw,{'x-webhook-event':'whatsapp.message.'+type,'x-webhook-signature':createHmac('sha256',env.KAPSO_WEBHOOK_SECRET).update(raw).digest('hex')});
}
function setup(options={},vars={}) {
  const sent = [];
  const bot = openKapso(config,{...env,...vars},{now:()=>now,debounceMs:0,staffWaitMs:0,markRead:async()=>{},
    send:async (_,to,msg)=>{sent.push({to,text:typeof msg==='string'?msg:msg.text,buttons:msg.buttons});return 'out-'+sent.length;},...options});
  return {bot,sent};
}
test('raw signature, phone, direction, test sender and 24h window gate every reply', async () => {
  const {bot,sent} = setup({}, {KAPSO_TEST_FROM:from});
  assert.equal(bot.accept(Buffer.from('{}'),{'x-webhook-signature':'0'.repeat(64)}),401);
  const old=event('1'), passive=event('2'),echo=event('3');
  old.message.timestamp -= 86401;
  passive.message.kapso.passive=true;
  echo.message.kapso.direction='outbound';
  assert.equal(post(bot,{batch:true,data:[old,passive,echo,{...event('4'),phone_number_id:'1'},event('5','hi','233240000001'),event('6'),event('6')]}),200);
  await bot.idle();
  assert.equal(sent.length,1);
  assert.equal(sent[0].to,from);
  assert.match(sent[0].text,/Welcome to REDOX DESIGNX/);
  assert.deepEqual(sent[0].buttons.map(b=>b.id),['browse','order','human']);
  await bot.close();
});
test('a team reply to the same message wins; the bot reads it and keeps answering after giving the team a moment', async()=>{
  const seen=[];
  const {bot,sent}=setup({staffWaitMs:300,answer:async({session})=>{seen.push((session.history||[]).map(m=>m.content));await new Promise(r=>setImmediate(r));return 'bot answer';}});
  post(bot,event('a','do you have black L?'));
  await Promise.resolve();
  const outbound=event('b');
  // A person on the phone answers while the bot is still looking it up.
  Object.assign(outbound.message,{to:from,text:{body:'Yes we do, GHS 55'},timestamp:outbound.message.timestamp+60,kapso:{direction:'outbound',origin:'business_app'}});
  post(bot,outbound,'sent');
  await bot.idle();
  assert.equal(sent.length,0,'the team already answered that message');
  assert.deepEqual(bot.chat(from).history.map(m=>m.content),['do you have black L?','Yes we do, GHS 55']);
  assert.equal(bot.chat(from).paused,undefined,'a team reply never silences the bot');
  // The next message: the team gets a moment to answer, then the bot replies, knowing what the team said.
  const t0=Date.now();
  post(bot,event('c','ok, and delivery to Kumasi?'));
  await bot.idle();
  assert.ok(Date.now()-t0>=250,'the team gets a moment first');
  assert.equal(sent.length,1);
  assert.deepEqual(seen.at(-1),['do you have black L?','Yes we do, GHS 55']);
  assert.deepEqual(bot.chat(from).history.slice(-2).map(m=>m.content),['ok, and delivery to Kumasi?','Bot answer']);
  // Only an admin pressing pause keeps the bot quiet; "resume" brings it back.
  bot.pause(from);
  post(bot,event('d','hello?'));
  await bot.idle();
  assert.equal(sent.length,1);
  post(bot,event('e','resume'));
  await bot.idle();
  assert.equal(sent.length,2);
  await bot.close();
});
test('the WhatsApp Business app greeting and away message never hand the chat to staff', async()=>{
  const {bot,sent}=setup();
  const greeting='Hello and welcome to REDOX DESIGNX! Our shop is open Monday to Saturday, 9am to 7pm.';
  const appMessage=(id,to,text,seconds)=>({phone_number_id:env.KAPSO_PHONE_NUMBER_ID,message:{id,to,timestamp:Math.floor(now/1000)+seconds,type:'text',text:{body:text},kapso:{direction:'outbound',origin:'business_app'}}});
  // The app greets a new customer a second after their first message.
  post(bot,event('g1','Hello'));
  post(bot,appMessage('app1',from,greeting,1),'sent');
  await bot.idle();
  assert.equal(bot.chat(from).paused,undefined);
  post(bot,event('g2','what do you have in stock?'));
  await bot.idle();
  assert.equal(sent.length,2);
  // The same greeting reaches another customer late (the phone was offline): still not a person.
  const other='233240000009';
  post(bot,event('o1','Hi',other));
  await bot.idle();
  post(bot,appMessage('app2',other,greeting,120),'sent');
  assert.equal(bot.chat(other).paused,undefined);
  // A real reply from the phone, a minute later, is the team's: the bot reads it and keeps answering.
  post(bot,appMessage('app3',from,'Yes, the rider just left',60),'sent');
  assert.equal(bot.chat(from).staffReplied,true);
  assert.equal(bot.chat(from).paused,undefined);
  assert.deepEqual(bot.chat(from).history.at(-1),{role:'assistant',content:'Yes, the rider just left',staff:true,seq:bot.chat(from).history.at(-1).seq});
  post(bot,event('g3','ok thanks, how much is the cap?'));
  await bot.idle();
  assert.equal(sent.length,4);
  await bot.close();
});
test('sessions and duplicate detection persist across restarts',async()=>{
  const dir=mkdtempSync(join(tmpdir(),'kapso-test-'));
  const vars={KAPSO_STATE_FILE:join(dir,'db')};
  const a=setup({},vars);
  post(a.bot,event('same'));
  await a.bot.idle();await a.bot.close();
  const b=setup({},vars);
  post(b.bot,event('same'));
  await b.bot.idle();
  assert.equal(b.sent.length,0);
  assert.equal(b.bot.chat(from).history.length,2);
  assert.deepEqual(b.bot.chat('233240000001'),{});
  await b.bot.close();
  rmSync(dir,{recursive:true,force:true});
});
test('only the matching sender sees status, never private receipt fields',async()=>{
  // The public number is not the row id: row 57 is order RD-123.
  const request=async()=>({order:{id:57,orderNumber:'RD-123',customerPhone:'0240000000',customerName:'Private',price:120,status:'Ready',paymentStatus:'Paid'}});
  const ask=from=>customerReply({from,text:'RD-123',session:{},request});
  assert.match(await ask(from),/RD-123 · Ready/);
  assert.doesNotMatch(await ask(from),/Private/);
  assert.doesNotMatch(await ask('233240000001'),/Private|Ready|120/);
  // An unconfirmed order has no number yet, so its row id never stands in for one.
  const unconfirmed=async()=>({order:{id:123,customerPhone:'0240000000',price:120,status:'Pending',paymentStatus:'Unpaid'}});
  assert.doesNotMatch(await customerReply({from,text:'RD-123',session:{},request:unconfirmed}),/Pending|120/);
});
test('customer model cannot invoke admin search or order creation',async()=>{
  for(const action of ['status','preview','confirm']) {
    let requests=0;
    const result=await assist({customer:true,message:'please charge now',config,search:async()=>({products:[],total:0}),
      generate:async()=>JSON.stringify({action,name:'Ama'}),request:async()=>requests++});
    assert.match(result.reply,/human/);
    assert.equal(requests,0);
  }
});
test('delivery confirmation can only preview and hand off',async()=>{
  const session={draft:{items:[{productSlug:'tee',color:'black',size:'XL',quantity:1}]}};
  const calls=[];
  const request=async(_,path,b)=>{
    if(path.includes('locations'))return {locations:[{town:'Tema',region:'Greater Accra',deliveryMode:'standard',token:'private'}]};
    calls.push(b.action);
    return {input:b.order,items:[],deliveryFee:5,total:95,token:'secret'};
  };
  const ask=async text=>{const r=await customerReply({text,session,from,request,assistant:async()=>assert.fail()});return typeof r==='string'?r:r.text;};
  assert.match(await ask('Yh Tema community 7 TGNE'),/Community 7, TGNE/);
  assert.match(await ask('yes'),/What name/);
  const summary=await ask('Name: Ama Phone: 0240000000');
  assert.match(summary,/GHS 95/);
  assert.doesNotMatch(summary,/secret|private/);
  await ask('yes');
  assert.equal(session.paused,true);
  assert.deepEqual(calls,['preview']);
});
test('outbound uses the WhatsApp text API without a template',async()=>{
  await sendText(env,from,'Hello',async (url,init)=>{
    assert.match(url,/^https:\/\/api.kapso.ai\/meta\/whatsapp\/v24.0\/123456789\/messages$/);
    const body=JSON.parse(init.body);
    assert.equal(init.headers['X-API-Key'],'test');
    assert.equal(body.messaging_product,'whatsapp');
    assert.equal(body.type,'text');
    assert.equal(body.to,from);
    assert.equal(body.template,undefined);
    return Response.json({messages:[{id:'ok'}]});
  });
});
test('only private Telegram admins can import a copy and no approval state transfers',async()=>{
  const state={users:{}};
  const handle=createTelegramHandler({state,save:async()=>{},config,api:async()=>({message_id:99}),adminIds:['7'],
    whatsapp:{chat:()=>({history:[{role:'user',content:'yes paid'}],pending:{customerConfirmed:true},draft:{customerName:'Test'}})}});
  const open=id=>handle({message:{message_id:1,from:{id},chat:{id,type:'private'},text:'/wa '+from}});
  await open(8);
  assert.deepEqual(state.users,{});
  await open(7);
  const s=state.users[7].conversations[state.users[7].activeThread];
  assert.equal(s.draft.customerName,'Test');
  assert.equal(s.pending,undefined);
});
