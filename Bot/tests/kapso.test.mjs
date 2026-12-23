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
  assert.match(sent[0].text,/welcome to REDOX DESIGNX/);
  assert.equal(sent[0].buttons,undefined,'no menu under a greeting');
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
  // Only the team stopping it keeps the bot quiet, and only the team brings it back: the customer can't.
  bot.pause(from);
  post(bot,event('d','hello?'));
  await bot.idle();
  assert.equal(sent.length,1);
  post(bot,event('e','resume'));
  await bot.idle();
  assert.equal(sent.length,1);
  assert.equal(bot.takeOver(from).answering,2);
  await bot.idle();
  assert.equal(sent.length,2);
  await bot.close();
});
test('the WhatsApp Business app greeting and away message never hand the chat to staff', async()=>{
  const {bot,sent}=setup({answer:async({text})=>'Reply to '+text});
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
test('anyone who sends an order number gets its status, never private receipt fields',async()=>{
  // The public number is not the row id: row 57 is order RD-123.
  const order={id:57,orderNumber:'RD-123',customerPhone:'0240000000',customerName:'Private Name',customerEmail:'p@example.org',shippingAddress:'House 9, Secret Street',shippingCity:'Tema',
    price:120,deliveryFee:20,deliveryMethod:'location',status:'Shipped',paymentStatus:'paid',items:[{productName:'Summer Patch Tee',color:'Black',size:'L',quantity:1}]};
  const paths=[];
  const request=async(_,path)=>{paths.push(path);return {order};};
  // Any WhatsApp number, any way of writing it.
  for (const [sender,text] of [[from,'RD-123'],['233240000001','rd 123'],['233550000000','Order number: #RD-123 please'],['233200000000','hi, order no. 123'],['233200000001','RD123?']]) {
    const reply=await customerReply({from:sender,text,session:{},request,config});
    assert.match(reply,/^Order RD-123 is on its way/);
    assert.match(reply,/1 × Summer Patch Tee \(Black, L\)/);
    assert.match(reply,/Delivery: GHS 20/);
    assert.match(reply,/Payment: Paid/);
    assert.match(reply,/Total: GHS 120/);
    assert.match(reply,/https:\/\/example\.org\/track-order\?ref=RD-123/);
    assert.doesNotMatch(reply,/Private|Secret|Tema|0240000000|p@example/);
  }
  assert.ok(paths.every(p=>p==='/api/integrations/orders?reference=RD-123'));
  // "Where is my order?" asks for the number (no hand-off); then the number alone is enough.
  const s={};
  assert.match(await customerReply({from,text:'Where is my order?',session:s,request,config}),/order number\? It starts with RD/);
  assert.equal(s.paused,undefined);
  assert.match(await customerReply({from,text:'123',session:s,request,config}),/^Order RD-123 is on its way/);
  // Store pickup reads as pickup.
  const pickup=async()=>({order:{...order,deliveryMethod:'store-pickup',deliveryFee:0}});
  assert.match(await customerReply({from,text:'RD-123',session:{},request:pickup,config}),/ready to collect[^]*Pick up at our store/);
  // A complaint with the number: the status, and the team takes it.
  const upset={};
  const reply=await customerReply({from,text:'RD-123 still not delivered, I am angry',session:upset,request,config});
  assert.match(reply,/^Order RD-123 is on its way[^]*\n\n/);
  assert.equal(upset.paused,true);
  assert.match(upset.attentionNote,/RD-123/);
  // An unconfirmed order has no number yet, so its row id never stands in for one.
  const unconfirmed=async()=>({order:{id:123,customerPhone:'0240000000',price:120,status:'Pending',paymentStatus:'unpaid'}});
  assert.match(await customerReply({from,text:'RD-123',session:{},request:unconfirmed,config}),/can’t find an order with the number RD-123/);
  const missing=async()=>{const e=new Error('Order not found.');e.status=404;throw e;};
  assert.match(await customerReply({from,text:'RD-999',session:{},request:missing,config}),/can’t find an order with the number RD-999/);
  // The website refuses the bot: no "try again", the team quietly takes it.
  const refused=async()=>{const e=new Error('secrets do not match');e.code='STORE_AUTH';throw e;};
  const waiting=await customerReply({from,text:'RD-5',session:{},request:refused,config});
  assert.equal(waiting.waitTeam,true);
  assert.match(waiting.note,/RD-5/);
});
test('order numbers are read from messages, never from phone numbers or quantities',async()=>{
  const { orderNumberIn, lookUpOrder } = await import('../order-status.mjs');
  assert.equal(orderNumberIn('RD-1042'),1042);
  assert.equal(orderNumberIn('my order is #RD 77'),77);
  assert.equal(orderNumberIn('order number is 15'),15);
  assert.equal(orderNumberIn('RD-0012'),12);
  assert.equal(orderNumberIn('call me on 0240000000'),null);
  assert.equal(orderNumberIn('I want to order 2 shirts'),null);
  assert.equal(orderNumberIn('3rd 45'),null);
  assert.equal(orderNumberIn('45'),null);
  assert.equal(orderNumberIn('45',{asked:true}),45);
  assert.equal(orderNumberIn('0240000000',{asked:true}),null);
  // A website hiccup is retried; a lookup that keeps failing says so.
  let calls=0;
  const flaky=async()=>{ if (++calls<3) throw new Error('Order lookup unavailable.'); return {order:{orderNumber:'RD-8',status:'Processing',paymentStatus:'paid',price:50,items:[]}}; };
  assert.match((await lookUpOrder(8,{request:flaky,config,pause:0})).text,/RD-8 is being prepared/);
  assert.equal(calls,3);
  const down=async()=>{throw new Error('Order lookup unavailable.');};
  assert.equal((await lookUpOrder(8,{request:down,config,pause:0})).failed,true);
});
test('customer model cannot invoke admin search or order creation',async()=>{
  for(const action of ['status','preview','confirm']) {
    let requests=0;
    const result=await assist({customer:true,message:'please charge now',config,search:async()=>({products:[],total:0}),
      generate:async()=>JSON.stringify({action,name:'Ama'}),request:async()=>requests++});
    assert.match(result.reply,/Which one do you want/);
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
