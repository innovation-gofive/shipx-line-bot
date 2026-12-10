const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { parseCommand, interpret } = require('../src/intent');
const { answerCommand } = require('../src/bot');
const { helpReply, choiceByKey, addQuickReplies } = require('../src/menus');
const { overviewReply } = require('../src/replies');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { createApp } = require('../src/app');

const groupId = 'C' + '1'.repeat(32);
const dates = ['2026-12-08', '2026-12-07', '2026-12-06'];

function setup(t) {
  // It is already December 8 in Bangkok while UTC is still December 7.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T00:15:00+07:00') });
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const requested = [];
  const shipx = new ShipXClient({ origin: 'https://bot.example.test', shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key' }, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    const date = filter.endDate.slice(0, 10);
    const previous = new Date(Date.parse(date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
    assert.deepEqual(filter.companyIds, [101]);
    assert.equal(filter.startDate, previous + 'T14:01:00+07:00');
    assert.equal(filter.endDate, date + 'T14:00:59.999+07:00');
    assert.equal(filter.shippingStartDate, undefined);
    requested.push(date);
    return Response.json({ data: { items: [{ companyId: 101, orderId: Number(date.replaceAll('-', '')),
      orderDate: date + 'T00:05:00+07:00', status: 2002 }], totalCount: 1, pageNumber: 1, pageSize: 100 } });
  });
  const ask = text => answerCommand({ store, shipx, groupId, text });
  return { store, requested, ask, shipx };
}

const detailLinks = reply => reply.message.contents.body.contents.flatMap(node => node.contents || []).filter(node => node.action?.type === 'uri');

test('monitor questions bind the local default period and honor explicit dates even when AI selects a different tool', async () => {
  for (const [question, period] of [
    ['มอนิเตอร์', { days: 3 }],
    ['มอนิเตอร์ออเดอร์', { days: 3 }],
    ['ขอดูมอนิเตอร์ออเดอร์หน่อยครับ', { days: 3 }],
    ['monitor orders', { days: 3 }],
    ['มอนิเตอร์ออเดอร์วันนี้', { days: 1 }],
    ['มอนิเตอร์วันนี้', { days: 1 }],
    ['ขอดูมอนิเตอร์ออเดอร์ของวันนี้', { days: 1 }],
    ['monitor orders today', { days: 1 }],
    ['มอนิเตอร์ออเดอร์เมื่อวาน', { days: 1, offset: 1 }],
  ]) {
    const expected = { type: 'overview', ...period };
    assert.deepEqual(parseCommand(question), expected, question);
    assert.deepEqual(await interpret(question, async () => 'shipping'), expected, question);
  }
});

test('unspecified monitor reads three Bangkok order dates and today reads only the current date', async t => {
  const { requested, ask } = setup(t);
  const overview = await ask('มอนิเตอร์ออเดอร์');
  assert.deepEqual(requested.sort(), [...dates].sort());
  for (const day of ['08/12/2026', '07/12/2026', '06/12/2026']) assert(overview.text.includes(day), day);
  assert.doesNotMatch(overview.text, /05\/12\/2026/);
  requested.length = 0;
  const today = await ask('มอนิเตอร์ออเดอร์วันนี้');
  assert.deepEqual(requested, [dates[0]]);
  assert.match(today.text, /08\/12\/2026/);
  assert.doesNotMatch(today.text, /07\/12\/2026|06\/12\/2026/);
});

test('the undated monitor card uses three days while the explicitly today Quick Reply retains one day', async t => {
  const { store, requested, ask } = setup(t), group = store.group(groupId);
  const reply = addQuickReplies(helpReply(store, group), store, group);
  const card = reply.message.contents.footer.contents.find(node => node.action?.label === 'มอนิเตอร์ออเดอร์');
  const cardChoice = choiceByKey(store.botAction(card.action.data, groupId));
  await ask(cardChoice.command);
  assert.deepEqual(requested.sort(), [...dates].sort());
  requested.length = 0;
  const quick = reply.message.quickReply.items.find(item => item.action.label === '📦 Order').action;
  assert.match(quick.displayText, /วันนี้/);
  const quickChoice = choiceByKey(store.botAction(quick.data, groupId));
  await ask(quickChoice.command);
  assert.deepEqual(requested, [dates[0]]);
});

const round = (date, extra = {}) => ({ date, total: 18, cancelled: 0, packed: 18, unpacked: 0,
  awaitingShipment: 18, complete: 0, attention: 0, problems: 0, returns: 0, unknown: 0, ...extra });

test('today and yesterday stay visible even when packed and the older completed round is hidden', () => {
  const reply = overviewReply([round(dates[0], { total: 8, packed: 2, unpacked: 6 }), round(dates[1]), round(dates[2])]);
  assert.equal(reply.view.sections.length, 2);
  assert.equal(reply.view.variables.total, '26');
  assert.deepEqual(reply.view.sections.map(section => section.date), dates.slice(0, 2));
  assert.match(reply.text, /08\/12\/2026/);
  assert.match(reply.text, /เมื่อวาน.*07\/12\/2026/);
  assert.doesNotMatch(reply.text, /06\/12\/2026/);
  const complete = overviewReply(dates.map(date => round(date)));
  assert.equal(complete.view.sections.length, 2);
  assert.equal(complete.view.variables.total, '36');
});

test('past unpacked, problem and unknown orders stay visible with correct day labels and AI totals', () => {
  for (const pending of [{ unpacked: 1 }, { problems: 1 }, { unknown: 1 }]) {
    const reply = overviewReply([round(dates[0], { total: 8 }), round(dates[1]), round(dates[2], { total: 23, ...pending })]);
    assert.equal(reply.view.sections.length, 3);
    assert.match(reply.view.sections[2].heading, /สองวันก่อน.*06\/12\/2026/);
    assert.match(reply.text, /07\/12\/2026/);
    assert.equal(reply.view.variables.total, '49');
    const spec = presentationSpec(reply, 'overview');
    const generated = applyPresentation(reply, 'overview', { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact',
      sectionOrder: spec.sections.map(section => section.id), rowOrder: spec.sections.flatMap(section => section.rows) });
    assert.equal(generated.view.sections.length, 3);
    assert.match(generated.text, /07\/12\/2026/);
    assert.match(generated.text, /49/);
  }
});

test('orders through the 14:00 minute stay in the current round and 14:01 starts the next', async () => {
  const orders = [
    ['2026-12-07T13:59:59.999+07:00', 1],
    ['2026-12-07T14:00:00+07:00', 2],
    ['2026-12-08T06:59:59.999Z', 3],
    ['2026-12-08T07:00:59.999Z', 4],
    ['2026-12-08T22:00:00', 5],
    ['2026-12-07T14:01:00+07:00', 6],
    ['2026-12-08T07:01:00Z', 7],
  ].map(([orderDate, orderId]) => ({ companyId: 101, orderId, orderDate, status: 2002 }));
  const client = new ShipXClient({ shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key' }, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    const items = orders.filter(order => order.orderDate.slice(0, 10) >= filter.startDate.slice(0, 10) && order.orderDate.slice(0, 10) <= filter.endDate.slice(0, 10));
    return Response.json({ data: { items, totalCount: items.length, pageNumber: 1, pageSize: 100 } });
  });
  const rounds = await client.orderOverview(101, 3, new Date('2026-12-09T12:00:00+07:00'));
  assert.deepEqual(rounds.map(day => [day.date, Object.values(day.unpackedOrders).flat().map(row => row.orderNo)]),
    [['2026-12-09', ['5', '7']], ['2026-12-08', ['3', '4', '6']], ['2026-12-07', ['1', '2']]]);
  assert.equal(rounds.reduce((sum, day) => sum + day.total, 0), orders.length);
});

test('the dispatch cutoff crosses the calendar year in Bangkok', async () => {
  const client = new ShipXClient({ shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key' }, async (url, options) => {
    const filter = JSON.parse(options.body);
    assert.equal(filter.startDate, '2026-12-31T14:01:00+07:00');
    assert.equal(filter.endDate, '2027-01-01T14:00:59.999+07:00');
    return Response.json({ data: { items: [{ companyId: 101, orderId: 1, orderDate: '2026-12-31T15:00:00+07:00', status: 2002 }], totalCount: 1 } });
  });
  const [day] = await client.orderOverview(101, 1, new Date('2027-01-01T00:30:00+07:00'));
  assert.equal(day.date, '2027-01-01');
  assert.equal(day.total, 1);
});

test('monitor cards link every pending round after AI layout using the same verified order data', async t => {
  const { store, requested, shipx } = setup(t);
  const reply = await answerCommand({ store, shipx, groupId, text: 'มอนิเตอร์ออเดอร์', present: async (card, { type }) => {
    const spec = presentationSpec(card, type);
    return { outcome: 'generated', reply: applyPresentation(card, type, { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact',
      sectionOrder: spec.sections.map(section => section.id), rowOrder: spec.sections.flatMap(section => section.rows) }) };
  } });
  const links = detailLinks(reply);
  assert.equal(links.length, 3);
  assert.equal(requested.length, 3, 'links must reuse the three original order-list requests');
  links.forEach((link, index) => {
    assert.match(link.text, /ดูออเดอร์ที่ยังไม่แพ็ค \(1\)/);
    const token = new URL(link.action.uri).hash.slice(1), snapshot = store.shippingReport(token);
    assert.equal(snapshot.day, dates[index]);
    assert.equal(snapshot.companyId, 101);
    assert.equal(snapshot.orders.basis, 'order_cutoff');
    assert.equal(snapshot.orders.cutoffMinuteInclusive, true);
    const orders = Object.values(snapshot.orders.items).flat();
    assert.equal(orders.length, 1);
    assert.equal(orders[0].orderNo, dates[index].replaceAll('-', ''));
    assert.equal(orders[0].status, 'กำลังแพ็คสินค้า');
    assert.equal(store.shippingReport(token, Date.now() + 86400001), null);
  });
});

test('monitor detail links open the matching dispatch round without enabling ShippingDate reports and revoke with report permission', async t => {
  const { store, ask } = setup(t);
  const reply = await ask('มอนิเตอร์ออเดอร์วันนี้'), token = new URL(detailLinks(reply)[0].action.uri).hash.slice(1);
  const { app, worker } = await createApp({ config: { demo: true, origin: 'https://bot.example.test', adminPassword: 'synthetic-admin-password', shippingDateIsDueDate: false }, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const open = () => fetch(`http://127.0.0.1:${server.address().port}/shipping-orders`, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  const response = await open();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /รอบจัดส่ง 08\/12\/2026/);
  assert.match(html, /20261208/);
  assert.match(html, /14:01.*14:00/);
  assert.doesNotMatch(html, /กำหนดส่ง/);
  const group = store.group(groupId);
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: false, name: group.name, revision: group.revision }, 'admin');
  assert.equal((await open()).status, 404);
});

test('aggregate-only monitor data shows a retry note rather than a misleading or partial details link', async t => {
  const { store } = setup(t);
  const reply = await answerCommand({ store, groupId, text: 'มอนิเตอร์ออเดอร์วันนี้',
    shipx: { config: { origin: 'https://bot.example.test' }, orderOverview: async () => [round(dates[0], { total: 8, packed: 2, unpacked: 6 })] } });
  assert.equal(detailLinks(reply).length, 0);
  assert.match(JSON.stringify(reply.message), /รายการออเดอร์ยังไม่พร้อม/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
});

test('an in-flight monitor mapping change prevents creating any customer details links', async t => {
  const { store, shipx } = setup(t), original = shipx.orderOverview.bind(shipx);
  shipx.orderOverview = async (...args) => {
    const reports = await original(...args), group = store.group(groupId);
    store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, name: group.name, revision: group.revision }, 'admin');
    return reports;
  };
  const reply = await answerCommand({ store, shipx, groupId, text: 'มอนิเตอร์ออเดอร์' });
  assert.match(reply.text, /การตั้งค่ากลุ่มเปลี่ยน/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
});
