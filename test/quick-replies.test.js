const test = require('node:test');
const assert = require('node:assert/strict');
const { createHmac, createHash } = require('node:crypto');
const { Store } = require('../src/store');
const { ShipXClient } = require('../src/shipx');
const { answerCommand } = require('../src/bot');
const { choiceByKey } = require('../src/menus');
const { LineClient, addressedCommand } = require('../src/line');
const { createApp } = require('../src/app');
const { parseCommand } = require('../src/intent');
const groupId = 'C' + '1'.repeat(32), otherGroup = 'C' + '2'.repeat(32);
const config = { origin: 'https://bot.example.test', adminPassword: 'test-password-long-enough', lineSecret: 'synthetic-secret', lineToken: 'fake', shippingDateIsDueDate: true };
function setup(t) {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const map = extra => store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: true, name: 'Test', revision: store.group(groupId).revision, ...extra }, 'admin');
  const ask = (text, shipx = new ShipXClient({ demo: true, ...config })) => answerCommand({ store, groupId, text, shipx, quickReplyEnabled: true });
  return { store, map, ask };
}
const items = reply => reply.message?.quickReply?.items || [];
const actions = reply => items(reply).map(item => item.action);

test('help and text greetings carry native Quick Reply actions filtered by every permission combination', async t => {
  const { store, map, ask } = setup(t);
  for (let mask = 0; mask < 8; mask++) {
    const group = map({ orderEnabled: !!(mask & 1), stockEnabled: !!(mask & 2), reportEnabled: !!(mask & 4) });
    for (const text of ['', 'help', 'สวัสดี', 'แนะนำตัว']) {
      const reply = await ask(text, {}), labels = actions(reply).map(action => action.label);
      if (!text) {
        assert.equal(reply.message.type, 'text');
        assert.equal(reply.text, 'Shiny มาแล้วว 💛 มีอะไรให้ช่วยมั้ยจ้าาา');
        assert.equal(reply.message.contents, undefined);
      }
      assert.deepEqual(labels, [...(mask & 4 ? ['📦 Order'] : []), ...(mask & 2 ? ['📊 Stock'] : []), ...(mask & 4 ? ['🚚 Report'] : []), '💡 Help']);
      for (const item of items(reply)) {
        assert.equal(item.type, 'action'); assert.equal(item.action.type, 'postback'); assert(item.action.label.length <= 20);
        const selection = choiceByKey(store.botAction(item.action.data, groupId));
        assert(selection); assert(!selection.permission || group[selection.permission]);
        assert.doesNotMatch(item.action.displayText, /ค่ะ$/);
      }
    }
  }
});

test('the fixed menu respects report permissions, expires at 30 seconds and leaves the full-details link in the card', async t => {
  const { store, map, ask } = setup(t); map({ reportEnabled: false });
  const reply = await ask('ภาพรวมสต็อก'), list = actions(reply);
  assert.deepEqual(list.map(action => action.label), ['📊 Stock', '💡 Help']);
  assert(list.every(action => action.type === 'postback'));
  const inline = reply.message.contents.body.contents.find(node => node.action?.type === 'uri').action.uri;
  assert(store.stockReport(new URL(inline).hash.slice(1), Date.now() + 31000));
  for (const action of list) {
    assert(store.botAction(action.data, groupId, Date.now() + 29000));
    assert.equal(store.botAction(action.data, groupId, Date.now() + 30001), null);
  }
});

test('the four Quick Reply labels stay consistent across order and timeline cards while inline history navigation remains signed', async t => {
  const { store, ask } = setup(t), reply = await ask('order SO001');
  assert.deepEqual(actions(reply).map(action => action.label), ['📦 Order', '📊 Stock', '🚚 Report', '💡 Help']);
  const history = await ask('order SO001 timeline');
  assert.deepEqual(actions(history).map(action => action.label), ['📦 Order', '📊 Stock', '🚚 Report', '💡 Help']);
  const many = await ask('order SO001 timeline', { orderTimeline: async () => ({ outcome: 'found', order: { orderNo: 'SO001', status: 'กำลังแพ็คสินค้า' }, events: Array.from({ length: 12 }, () => ({ status: 'กำลังแพ็คสินค้า', timestamp: null })) }) });
  const older = many.message.contents.footer.contents.flatMap(node => node.contents || []).find(node => node.action?.label === 'ดูประวัติก่อนหน้า').action;
  assert.equal(choiceByKey(store.botAction(older.data, groupId)).page, 1);
  assert.equal(store.botAction(older.data, otherGroup), null);
  assert.equal(store.botAction(older.data, groupId, Date.now() + 86400001), null);
});

test('unknown or disabled groups and in-flight remapping never receive usable Quick Replies', async t => {
  const { store, map, ask } = setup(t);
  assert.equal(items(await answerCommand({ store, shipx: {}, groupId: 'C' + '9'.repeat(32), text: 'help' })).length, 0);
  map({ active: false }); assert.equal(items(await ask('help', {})).length, 0);
  map({});
  const reply = await ask('order SO001', { findOrder: async () => { map({}); return { outcome: 'found', order: { orderNo: 'SO001', status: 'กำลังแพ็คสินค้า' } }; } });
  assert.match(reply.text, /การตั้งค่ากลุ่มเปลี่ยน/); assert.equal(items(reply).length, 0);
});

test('a native Quick Reply reaches the signed webhook without a mention, while forged/copied/queued revoked buttons do not execute', async t => {
  const { store, map, ask } = setup(t), sent = [];
  const button = actions(await ask('help')).find(action => action.label === '📊 Stock');
  const { app, worker } = await createApp({ config, store, shipx: new ShipXClient({ demo: true }), line: { reply: async (_token, _text, message) => sent.push(message) } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const event = (id, group, data) => ({ webhookEventId: id, timestamp: Date.now(), replyToken: id, type: 'postback', source: { type: 'group', groupId: group }, postback: { data } });
  const post = async events => {
    const body = JSON.stringify({ events });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': createHmac('sha256', config.lineSecret).update(body).digest('base64') }, body });
    assert.equal(response.status, 200);
  };
  await post([event('valid', groupId, button.data), event('copied', otherGroup, button.data), event('forged', groupId, 'shiny:forged'),
    { webhookEventId: 'unmentioned', timestamp: Date.now(), replyToken: 'unmentioned', type: 'message', source: { type: 'group', groupId }, message: { type: 'text', text: 'ภาพรวมสต็อก' } }]);
  await worker.tick(); assert.equal(sent.length, 1); assert.match(sent[0].altText, /ภาพรวมสต็อก/);
  assert.equal(sent[0].quickReply, undefined, 'a button click must not reopen Quick Reply');
  await post([event('queued', groupId, button.data)]); map({ stockEnabled: false }); await worker.tick(); assert.equal(sent.length, 1);
});

test('only a genuine mention or calling Shiny by name admits a message, and expired Quick Replies cannot call the API', async t => {
  const { store } = setup(t), sent = [];
  for (const text of ['Shiny', '@shiny help', 'SHINY help', 'Shiny เช็กสต็อก SKU001']) assert.notEqual(addressedCommand({ type: 'text', text }), null);
  for (const text of ['help', 'เช็กสต็อก SKU001', 'sunshiny help', 'สถานะออเดอร์ SHINY-123']) assert.equal(addressedCommand({ type: 'text', text }), null);
  assert.equal((await answerCommand({ store, groupId, text: 'help', shipx: {} })).message.quickReply, undefined);
  let apiCalls = 0;
  const { app, worker } = await createApp({ config, store, shipx: { stockOverview: async () => { apiCalls++; assert.fail('expired action reached ShipX'); } }, line: { reply: async (_token, _text, message) => sent.push(message) } });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const post = async events => {
    const body = JSON.stringify({ events });
    const response = await fetch(`http://127.0.0.1:${server.address().port}/webhook`, { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Line-Signature': createHmac('sha256', config.lineSecret).update(body).digest('base64') }, body });
    assert.equal(response.status, 200); await worker.tick();
  };
  const message = (id, text) => ({ webhookEventId: id, timestamp: Date.now(), replyToken: id, type: 'message', source: { type: 'group', groupId }, message: { type: 'text', text } });
  await post([message('no-name', 'help')]); assert.equal(sent.length, 0);
  await post([message('named', 'Shiny help')]); assert.equal(sent.length, 1); assert(sent[0].quickReply);
  const data = sent[0].quickReply.items.find(item => item.action.label === '📊 Stock').action.data;
  const hash = createHash('sha256').update(data.slice(6)).digest('hex');
  store.db.prepare('UPDATE bot_actions SET expires_at=? WHERE token_hash=?').run(Date.now() - 1, hash);
  await post([{ webhookEventId: 'expired', timestamp: Date.now(), replyToken: 'expired', type: 'postback', source: { type: 'group', groupId }, postback: { data } }]);
  assert.equal(sent.length, 1); assert.equal(apiCalls, 0);
  const mentionOnly = message('mention-only', '@Shiny');
  mentionOnly.message.mention = { mentionees: [{ type: 'user', isSelf: true, index: 0, length: 6 }] };
  await post([message('name-only', 'shiny'), message('typed-tag-only', '@Shiny'), message('name-with-spaces', ' Shiny  '), mentionOnly]);
  assert.equal(sent.length, 5);
  for (const reply of sent.slice(1)) {
    assert.equal(reply.type, 'text');
    assert.equal(reply.text, 'Shiny มาแล้วว 💛 มีอะไรให้ช่วยมั้ยจ้าาา');
    assert.equal(reply.contents, undefined);
    assert(reply.quickReply);
  }
  assert.equal(apiCalls, 0);
  assert.equal(store.support.list().total, 0);
});

test('LINE receives Quick Reply on both text and Flex messages without additional configuration', async t => {
  const { ask } = setup(t), payloads = [];
  const line = new LineClient(config, async (_url, options) => { payloads.push(JSON.parse(options.body)); return Response.json({}); });
  for (const question of ['สวัสดี', 'help']) {
    const reply = await ask(question); await line.reply('synthetic-reply', reply.text, reply.message);
  }
  assert.deepEqual(payloads.map(payload => payload.messages[0].type), ['text', 'flex']);
  assert(payloads.every(payload => payload.messages[0].quickReply.items.length === 4));
});

test('Help teaches only permitted questions and every example is understood without AI training', async t => {
  const { store, map } = setup(t);
  for (let mask = 0; mask < 8; mask++) {
    map({ orderEnabled: !!(mask & 1), stockEnabled: !!(mask & 2), reportEnabled: !!(mask & 4) });
    const reply = await answerCommand({ store, groupId, text: 'help', shipx: {}, classify: () => assert.fail('Help must not call AI') });
    assert.match(reply.text, /ตัวอย่างคำถาม/);
    assert.equal(reply.text.includes('Shiny สถานะออเดอร์ SO001'), !!(mask & 1));
    assert.equal(reply.text.includes('Shiny เช็กสต็อก SKU001'), !!(mask & 2));
    assert.equal(reply.text.includes('Shiny รายงานการจัดส่งวันนี้'), !!(mask & 4));
    assert.equal(reply.text.includes('Shiny รายงานยอดขายวันนี้'), !!(mask & 4));
    const examples = reply.text.split('\n').filter(line => line.startsWith('• Shiny '));
    for (const example of examples) {
      const command = parseCommand(addressedCommand({ type: 'text', text: example.slice(2) }));
      assert(command && command.type !== 'help', example);
    }
  }
});

test('Order opens the scheduled shipping monitor and other Quick Replies open their mapped-company features', async t => {
  const { store, ask } = setup(t), demo = new ShipXClient({ demo: true }), calls = [];
  const menu = actions(await ask(''));
  const shipx = {
    shippingProgress: async (id, now, offset, options) => { calls.push(['📦 Order', id, offset, options.allDue]); return demo.shippingProgress(id, now, offset, options); },
    stockOverview: async id => { calls.push(['📊 Stock', id]); return demo.stockOverview(id); },
    dailyShippedOrders: async (id, now, signal, offset) => { calls.push(['🚚 Report', id, offset]); return demo.dailyShippedOrders(id, now, signal, offset); },
  };
  for (const action of menu) {
    const selection = choiceByKey(store.botAction(action.data, groupId));
    const reply = await answerCommand({ store, groupId, text: selection.command, shipx });
    assert.equal(reply.message.quickReply, undefined);
    if (action.label === '📦 Order') {
      const header = reply.message.contents.header.contents;
      assert.equal(header[1].text, 'มอนิเตอร์ออเดอร์');
      assert.match(header[2].contents[1].text, /^วันที่ \d{2}\/\d{2}\/\d{4}$/u);
    }
    if (action.label === '💡 Help') assert.match(reply.text, /ตัวอย่างคำถาม/);
  }
  assert.deepEqual(calls, [['📦 Order', 101, 0, false], ['📊 Stock', 101], ['🚚 Report', 101, 0]]);
});
