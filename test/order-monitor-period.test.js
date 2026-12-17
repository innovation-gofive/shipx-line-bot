const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { parseCommand, interpret } = require('../src/intent');
const { answerCommand } = require('../src/bot');
const { helpReply, choiceByKey, addQuickReplies } = require('../src/menus');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { createApp } = require('../src/app');

const groupId = 'C' + '1'.repeat(32);
const dates = ['2026-12-08', '2026-12-07', '2026-12-06'];

function setup(t, statuses = [2002]) {
  // It is already December 8 in Bangkok while UTC is still December 7.
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-12-08T00:15:00+07:00') });
  const store = new Store(':memory:');
  store.seedDemo();
  t.after(() => store.close());
  const requested = [];
  const shipx = new ShipXClient({ origin: 'https://bot.example.test', shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key', shippingDateIsDueDate: true }, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    const date = filter.shippingEndDate.slice(0, 10);
    assert.deepEqual(filter.companyIds, [101]);
    assert.equal(filter.shippingStartDate, date + 'T00:00:00+07:00');
    assert.equal(filter.shippingEndDate, date + 'T23:59:59.999+07:00');
    assert.equal(filter.startDate, undefined);
    assert.equal(filter.endDate, undefined);
    requested.push(date);
    const items = statuses.map((status, index) => ({ companyId: 101, orderId: index + 1, orderType: index % 2,
      orderDocumentNo: date.replaceAll('-', '') + (index ? `-${index}` : ''), orderDate: date, shippingDate: date, status }));
    return Response.json({ data: { items, totalCount: items.length, pageNumber: 1, pageSize: 100 } });
  });
  const ask = text => answerCommand({ store, shipx, groupId, text });
  return { store, requested, ask, shipx };
}

const detailLinks = reply => (reply.message.contents.type === 'carousel' ? reply.message.contents.contents : [reply.message.contents]).flatMap(bubble => bubble.body.contents).filter(node => node.action?.type === 'uri');

test('monitor and Order use the same new layout and keep a problem-only backlog visible and linked', async t => {
  const { store, shipx, ask } = setup(t);
  const statuses = [...Array(590).fill(2005), ...Array(18).fill(3001), 5001, 5002, 3004];
  shipx.ordersDueForShipping = async (company, date, signal, from) => {
    assert.equal(company, 101);
    assert.equal(from, dates[2]);
    return statuses.map((status, i) => ({ orderId: i + 1, orderDocumentNo: 'SO' + (i + 1), status, orderType: 0 }));
  };
  let presentation;
  const typed = await answerCommand({ store, shipx, groupId, text: 'มอนิเตอร์ออเดอร์วันนี้', present: async (card, { type }) => {
    presentation = type;
    const spec = presentationSpec(card, type);
    return { outcome: 'generated', reply: applyPresentation(card, type, { title: spec.titles[0], summaryTemplate: spec.templates[1], density: 'compact',
      sectionOrder: spec.sections.map(section => section.id), rowOrder: spec.sections.flatMap(section => section.rows).reverse() }) };
  } });
  assert.equal(presentation, 'shipping');
  assert.match(typed.text, /ยังแพ็คไม่เสร็จ 0 ออเดอร์ มีปัญหา \/ ของหมด 1 ออเดอร์/);
  for (const reply of [typed, await ask(choiceByKey('orders_today').command), await ask(choiceByKey('orders').command)]) {
    const { header, body, footer } = reply.message.contents;
    assert.equal(header.background.type, 'linearGradient');
    assert.deepEqual(footer.contents[0].contents.map(node => node.text), ['รายงานการจัดส่ง', 'ความคืบหน้าแพ็ค']);
    const rows = body.contents[2].contents.filter(node => node.type === 'box');
    const counts = Object.fromEntries(rows.map(node => node.contents.slice(1).map(part => part.text)));
    assert.equal(counts['ยังแพ็กไม่เสร็จ'], '0');
    assert.equal(counts['มีปัญหา / ของหมด'], '1');
    assert.equal(counts['ออเดอร์ทั้งหมด'], '611');
    assert.match(JSON.stringify(body), /590 จาก 591 ออเดอร์/);
    const [link] = detailLinks(reply);
    assert.equal(link.contents[0].text, 'ดู 1 ออเดอร์ที่ต้องติดตาม ›');
    const snapshot = store.shippingReport(new URL(link.action.uri).hash.slice(1));
    assert.deepEqual(snapshot.orders.items.b2c.map(item => item.orderNo), ['SO611']);
  }
});

test('monitor questions bind the local default period and honor explicit dates even when AI selects a different tool', async () => {
  for (const [question, period] of [
    ['มอนิเตอร์', { days: 1 }],
    ['มอนิเตอร์ออเดอร์', { days: 1 }],
    ['ขอดูมอนิเตอร์ออเดอร์หน่อยครับ', { days: 1 }],
    ['monitor orders', { days: 1 }],
    ['มอนิเตอร์ออเดอร์วันนี้', { days: 1 }],
    ['มอนิเตอร์วันนี้', { days: 1 }],
    ['ขอดูมอนิเตอร์ออเดอร์ของวันนี้', { days: 1 }],
    ['monitor orders today', { days: 1 }],
    ['มอนิเตอร์ออเดอร์เมื่อวาน', { days: 1, offset: 1 }],
    ['มอนิเตอร์ออเดอร์ย้อนหลัง 3 วัน', { days: 3 }],
    ['มอนิเตอร์ออเดอร์วันที่ 17/12/2569 ครับ', { days: 1, date: '2026-12-17' }],
    ['monitor orders 2026-12-17', { days: 1, date: '2026-12-17' }],
  ]) {
    const expected = { type: 'overview', ...period };
    assert.deepEqual(parseCommand(question), expected, question);
    assert.deepEqual(await interpret(question, async () => 'shipping'), expected, question);
  }
  assert.deepEqual(parseCommand('มอนิเตอร์ออเดอร์ 31/02/2026'), { type: 'help' });
});

test('monitor defaults to today in Bangkok and reads a requested date on its own', async t => {
  const { requested, ask } = setup(t);
  const overview = await ask('มอนิเตอร์ออเดอร์');
  assert.deepEqual(requested, [dates[0]]);
  assert.match(overview.message.contents.header.contents[2].contents[1].text, /วันที่ 08\/12\/2026/);
  assert.doesNotMatch(JSON.stringify(overview.message), /07\/12\/2026|06\/12\/2026/);
  requested.length = 0;
  const selected = await ask('มอนิเตอร์ออเดอร์วันที่ 17/12/2026');
  assert.deepEqual(requested, ['2026-12-17']);
  assert.match(selected.text, /มอนิเตอร์ออเดอร์วันที่ 17\/12\/2026/);
  assert.doesNotMatch(selected.text, /08\/12\/2026|14:00/);
});

test('the monitor button and the scheduled shipping monitor Quick Reply both default to today', async t => {
  const { store, requested, ask } = setup(t), group = store.group(groupId);
  const reply = addQuickReplies(helpReply(store, group), store, group);
  const card = reply.message.contents.footer.contents.find(node => node.action?.label === 'ความคืบหน้าแพ็ควันนี้');
  const cardChoice = choiceByKey(store.botAction(card.action.data, groupId));
  const overview = await ask(cardChoice.command);
  assert.equal(overview.message.contents.header.contents[1].text, 'มอนิเตอร์ออเดอร์');
  assert.deepEqual(requested, [dates[0]]);
  requested.length = 0;
  const quick = reply.message.quickReply.items.find(item => item.action.label === '📦 Order').action;
  assert.match(quick.displayText, /วันนี้/);
  const quickChoice = choiceByKey(store.botAction(quick.data, groupId));
  const schedule = await ask(quickChoice.command);
  const monitorDate = reply => reply.message.contents.header.contents[2].contents[1].text;
  assert.equal(monitorDate(schedule), 'วันที่ 08/12/2026');
  assert.deepEqual(requested, [dates[0]]);
  requested.length = 0;
  const yesterday = await ask('ขอดูความคืบหน้าแพ็คเมื่อวาน');
  const selected = await ask('ขอดูมอนิเตอร์ออเดอร์ตามวันกำหนดส่งวันที่ 17/12/2569');
  assert.equal(monitorDate(yesterday), 'วันที่ 07/12/2026');
  assert.equal(monitorDate(selected), 'วันที่ 17/12/2026');
  assert.deepEqual(requested, [dates[1], '2026-12-17']);
});

test('monitor history only hides a completed third day, retaining problem and unknown statuses', async t => {
  const { shipx, store } = setup(t);
  for (const status of [2005, 2002, 3003, 3004, 3000, 9999]) {
    shipx.ordersDueForShipping = async (_, date) => [{ orderId: 55, status: date === dates[2] ? status : 2005 }];
    const reply = await answerCommand({ store, shipx, groupId, text: 'มอนิเตอร์ออเดอร์ย้อนหลัง 3 วัน' });
    const cards = reply.message.contents.contents;
    assert.equal(cards.length, status === 2005 ? 2 : 3);
    cards.forEach((bubble, i) => {
      assert.equal(bubble.header.contents[1].text, 'มอนิเตอร์ออเดอร์');
      assert.equal(bubble.header.contents[2].contents[1].text, 'วันที่ ' + dates[i].split('-').reverse().join('/'));
      assert.equal(bubble.header.contents[0].contents[1].text, store.group(groupId).company_name);
      assert.equal(bubble.footer.contents.at(-1).text, store.group(groupId).company_name + ' x APF');
    });
  }
});

test('the selected Bangkok shipping date includes orders created well before it and after 14:00 on that day', async () => {
  const orders = [
    ['2026-11-30T13:00:00+07:00', '2026-12-07T17:00:00Z', 1],
    ['2026-12-08T14:01:00+07:00', '2026-12-08T23:59:59.999+07:00', 2],
    ['2026-12-08T10:00:00+07:00', '2026-12-08T17:00:00Z', 3],
  ].map(([orderDate, shippingDate, orderId]) => ({ companyId: 101, orderId, orderDate, shippingDate, status: 2002 }));
  const client = new ShipXClient({ shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key', shippingDateIsDueDate: true }, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const filter = JSON.parse(options.body);
    const items = orders.filter(order => Date.parse(order.shippingDate) >= Date.parse(filter.shippingStartDate) &&
      Date.parse(order.shippingDate) <= Date.parse(filter.shippingEndDate));
    return Response.json({ data: { items, totalCount: items.length, pageNumber: 1, pageSize: 100 } });
  });
  const [day] = await client.orderOverview(101, 1, new Date('2026-12-08T19:00:00+07:00'));
  assert.equal(day.total, 2);
  assert.deepEqual(day.followUp.unknown.map(row => row.orderNo), ['1', '2']);
});

test('shipping dates at the start of a new Bangkok calendar year may still be in the previous UTC year', async () => {
  const client = new ShipXClient({ shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'synthetic-key', shippingDateIsDueDate: true }, async (url, options) => {
    const filter = JSON.parse(options.body);
    assert.equal(filter.shippingStartDate, '2027-01-01T00:00:00+07:00');
    assert.equal(filter.shippingEndDate, '2027-01-01T23:59:59.999+07:00');
    return Response.json({ data: { items: [{ companyId: 101, orderId: 1, shippingDate: '2026-12-31T17:00:00Z', status: 2002 }], totalCount: 1 } });
  });
  const [day] = await client.orderOverview(101, 1, new Date('2027-01-01T00:30:00+07:00'));
  assert.equal(day.date, '2027-01-01');
  assert.equal(day.total, 1);
});

test('monitor history links every pending round using the same verified order data', async t => {
  const { store, requested, ask } = setup(t);
  const reply = await ask('มอนิเตอร์ออเดอร์ย้อนหลัง 3 วัน');
  const links = detailLinks(reply);
  assert.equal(links.length, 3);
  assert.equal(requested.length, 3, 'links must reuse the three original order-list requests');
  links.forEach((link, index) => {
    assert.match(link.contents[0].text, /ดู 1 ออเดอร์ที่ยังแพ็กไม่เสร็จ/);
    const token = new URL(link.action.uri).hash.slice(1), snapshot = store.shippingReport(token);
    assert.equal(snapshot.day, dates[index]);
    assert.equal(snapshot.companyId, 101);
    assert.equal(snapshot.orders.basis, 'shipping_date');
    const orders = Object.values(snapshot.orders.items).flat();
    assert.equal(orders.length, 1);
    assert.equal(orders[0].orderNo, dates[index].replaceAll('-', ''));
    assert.equal(orders[0].status, 'กำลังแพ็คสินค้า');
    assert.equal(store.shippingReport(token, Date.now() + 86400001), null);
  });
});

test('one detail link contains both unpacked and unrecognized orders on the requested shipping date', async t => {
  const { store, ask } = setup(t, [2002, 9999, 2005]);
  const reply = await ask('มอนิเตอร์ออเดอร์ 07/12/2026');
  assert.match(reply.text, /ยังตรวจสถานะไม่ได้: 1/);
  const links = detailLinks(reply);
  assert.equal(links.length, 1);
  assert.match(links[0].contents[0].text, /ดู 2 ออเดอร์ที่ต้องติดตาม/);
  const token = new URL(links[0].action.uri).hash.slice(1);
  const { app, worker } = await createApp({ config: { demo: true, origin: 'https://bot.example.test', adminPassword: 'synthetic-admin-password', shippingDateIsDueDate: true }, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const open = () => fetch(`http://127.0.0.1:${server.address().port}/shipping-orders`, { method: 'POST', headers: { Authorization: 'Bearer ' + token } });
  const response = await open();
  assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /กำหนดส่ง 07\/12\/2026/);
  assert.match(html, /20261207<\/td><td>กำลังแพ็คสินค้า/);
  assert.match(html, /20261207-1<\/td><td>ยังระบุความหมายของสถานะนี้ไม่ได้/);
  assert.doesNotMatch(html, /20261207-2|14:01|ตัดรอบ/);
  const group = store.group(groupId);
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, stockEnabled: true, reportEnabled: false, name: group.name, revision: group.revision }, 'admin');
  assert.equal((await open()).status, 404);
});

test('the monitor shows a detail link even when there are no unpacked orders', async t => {
  const { store, ask } = setup(t, [9999, 3000]);
  const reply = await ask('มอนิเตอร์ออเดอร์');
  assert.match(reply.text, /ยังแพ็คไม่เสร็จ: 0/);
  const [link] = detailLinks(reply);
  assert.match(link.contents[0].text, /ดู 2 ออเดอร์ที่ต้องติดตาม/);
  const snapshot = store.shippingReport(new URL(link.action.uri).hash.slice(1));
  assert.equal(snapshot.orders.items.b2c[0].stage, 'unknown');
  assert.equal(snapshot.orders.items.b2b[0].status, 'รอยืนยันการยกเลิก');
});

test('aggregate-only monitor data shows a retry note rather than a misleading or partial details link', async t => {
  const { store } = setup(t);
  const reply = await answerCommand({ store, groupId, text: 'มอนิเตอร์ออเดอร์วันนี้',
    shipx: { config: { origin: 'https://bot.example.test' }, shippingProgress: async () => ({ date: dates[0], scheduled: 8, due: 8, packed: 2, packedPercent: 25, toPack: 6, unknown: 0, cancelled: 0, readyToShip: 2, shipped: 0 }) } });
  assert.equal(detailLinks(reply).length, 0);
  assert.match(JSON.stringify(reply.message), /รายการออเดอร์ยังไม่พร้อม/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
});

test('an in-flight monitor mapping change prevents creating any customer details links', async t => {
  const { store, shipx } = setup(t), original = shipx.shippingProgress.bind(shipx);
  shipx.shippingProgress = async (...args) => {
    const reports = await original(...args), group = store.group(groupId);
    store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, name: group.name, revision: group.revision }, 'admin');
    return reports;
  };
  const reply = await answerCommand({ store, shipx, groupId, text: 'มอนิเตอร์ออเดอร์' });
  assert.match(reply.text, /การตั้งค่ากลุ่มเปลี่ยน/);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
});
