const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient } = require('../src/shipx');
const { answerCommand } = require('../src/bot');
const { choiceByKey } = require('../src/menus');

const groupId = 'C' + '1'.repeat(32);
function setup(t) {
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const shipx = new ShipXClient({ demo:true, origin:'https://example.test', shippingDateIsDueDate:true });
  const ask = (text, extra={}) => answerCommand({store, groupId, shipx, text, ...extra});
  const press = action => {
    const choice = choiceByKey(store.botAction(action.data, groupId));
    assert(choice);
    return ask(choice.command, {comparison:choice.comparison, actionPage:choice.page});
  };
  return { store, shipx, ask, press };
}
function actions(reply) {
  const result = [];
  JSON.stringify(reply.message.contents, (key, value) => {
    if (key === 'action') result.push(value);
    return value;
  });
  return result;
}

test('Order and typed monitor share the review list and do not loop to today', async t => {
  const {ask,press,store} = setup(t);
  const welcome = await ask('', {quickReplyEnabled:true});
  const order = await press(welcome.message.quickReply.items[0].action);
  const snapshots = [];
  for (const reply of [order, await ask('มอนิเตอร์ออเดอร์วันนี้'), await ask('ความคืบหน้าแพ็ค')]) {
    const links = actions(reply);
    assert.deepEqual(links.map(a=>a.type), ['uri']);
    const saved = store.shippingReport(new URL(links[0].uri).hash.slice(1));
    assert.equal(Object.values(saved.orders.items).flat().length, 4);
    snapshots.push(saved.orders.items);
  }
  assert.deepEqual(snapshots[0],snapshots[1]);
  assert.deepEqual(snapshots[1],snapshots[2]);
  const yesterday = await ask('มอนิเตอร์ออเดอร์เมื่อวาน');
  const [only] = actions(yesterday);
  const date = store.shippingReport(new URL(only.uri).hash.slice(1)).day;
  assert.match(JSON.stringify(yesterday.message), new RegExp(date.split('-').reverse().join('/')));
  assert.equal(actions(yesterday).length,1);
});

test('status and timeline navigate with the same scoped reference', async t => {
  const {ask,press,store}=setup(t);
  const order=await ask('order SO001');
  const [next]=actions(order);
  assert.equal(next.label,'ดูไทม์ไลน์ออเดอร์');
  assert.equal(store.botAction(next.data,'C'+'2'.repeat(32)),null);
  const timeline=await press(next);
  assert.equal(choiceByKey(store.botAction(next.data, groupId)).command,'order SO001 timeline');
  assert.match(timeline.text,/ไทม์ไลน์ออเดอร์ 250001/);
  assert.equal(choiceByKey(store.botAction(actions(timeline)[0].data, groupId)).command,'order SO001');
  assert.equal((await press(actions(timeline)[0])).text,order.text);
});

test('sales compare is on demand and anchored to the card date, with equal non-overlapping periods', async t=>{
  const {ask,press,shipx,store}=setup(t);
  const calls=[];
  shipx.salesReport=async (company,days,now)=>{
    calls.push([company,days,now.toISOString().slice(0,10)]);
    const previous=calls.length===3;
    return {from:previous?'2026-12-27':'2026-12-30',to:previous?'2026-12-29':'2027-01-01',
      totalRevenue:previous?150:100,totalItems:2,totalOrders:1};
  };
  const [button]=actions(await ask('ยอดขายย้อนหลัง 3 วัน'));
  assert.equal(calls.length,1);
  assert.equal(store.botAction(button.data,'C'+'2'.repeat(32)),null);
  const comparison=await press(button);
  assert.deepEqual(calls.slice(1),[[101,3,'2027-01-01'],[101,3,'2026-12-29']]);
  assert.match(comparison.text,/-50.00/);
  assert.deepEqual(actions(comparison),[]);
});

test('no links to empty reorder results and no non-stock actions for SKU',async t=>{
  const {ask,shipx}=setup(t);
  assert.deepEqual(actions(await ask('stock SKU001')).map(a=>a.label),['ภาพรวมสต็อก']);
  const report=await shipx.stockOverview(101);
  shipx.stockOverview=async()=>({...report,reorderSkus:0,reorder:[]});
  assert.deepEqual(actions(await ask('ภาพรวมสต็อก')).map(a=>a.type),['uri']);
  assert.deepEqual(actions(await ask('สต็อกไหนถึงจุด Reorder')).map(a=>a.label),['ภาพรวมสต็อก']);
});
