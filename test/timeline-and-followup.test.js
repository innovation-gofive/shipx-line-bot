const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SEARCH_ENDPOINT, SHIPPING_ENDPOINT } = require('../src/shipx');
const { parseCommand, interpret, createClassifier } = require('../src/intent');
const { answerCommand } = require('../src/bot');
const { choiceByKey } = require('../src/menus');
const { orderTimelineReply, shippingReply } = require('../src/replies');
const { timelineTimestamp } = require('../src/order-timeline');
const { shippingIssuesLink, renderShippingReport } = require('../src/shipping-report');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { createNotifications } = require('../src/notifications');
const { createApp } = require('../src/app');
const groupId = 'C' + '1'.repeat(32), otherGroup = 'C' + '2'.repeat(32);
const reference = '261202SJW7YERH';
const config = { origin: 'https://bot.example.test', shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake', shippingDateIsDueDate: true, adminPassword: 'test-password-long-enough' };
const owned = { companyId: 101, orderId: 7, platformOrderId: reference, status: 2002 };
const event = (index, extra) => ({ eventId: index, statusCode: [1001, 1003, 2001, 2002][(index - 1) % 4], timestamp: new Date(Date.parse('2026-12-01T00:00:00Z') + index * 60000).toISOString(), eventType: 'STATUS_CHANGED', ...extra });
const search = (rows = [owned]) => Response.json({ data: { data: rows, hasMore: false } });
const history = (events, id = 7) => Response.json({ data: { orderId: id, timeline: events } });
function setup(t) {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const map = extra => store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: true, reportEnabled: true, stockEnabled: true, name: 'Test', revision: store.group(groupId).revision, ...extra }, 'admin');
  return { store, map };
}
function generated(reply, type) {
  const spec = presentationSpec(reply, type);
  return applyPresentation(reply, type, { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact', sectionOrder: spec.sections.map(s => s.id), rowOrder: spec.sections.flatMap(s => s.rows) });
}
const uri = reply => reply.message.contents.body.contents.find(component => component.action?.type === 'uri')?.action.uri;

test('introduction and capabilities are concise, permission-scoped, omit cutoff times and end with จ้าาา', async t => {
  const { store, map } = setup(t);
  for (let mask = 0; mask < 8; mask++) {
    map({ orderEnabled: !!(mask & 1), stockEnabled: !!(mask & 2), reportEnabled: !!(mask & 4) });
    for (const text of ['แนะนำตัว', 'ทำอะไรได้บ้าง']) {
      const result = await answerCommand({ store, groupId, text, shipx: {}, classify: () => assert.fail('Introduction must stay local') });
      assert.match(result.text, /Shiny.*ShipX/s); assert.match(result.text, /จ้าาา$/);
      assert.doesNotMatch(result.text, /\d{1,2}:\d{2}|ก่อน.*น\./); assert(result.text.length < 220);
      assert.equal(result.text.includes('สถานะออเดอร์'), !!(mask & 1));
      assert.equal(result.text.includes('สต็อก'), !!(mask & 2));
      assert.equal(result.text.includes('รายงาน'), !!(mask & 4));
    }
  }
});

test('timeline questions bind exactly one reference in English and Thai and redact it before AI', async () => {
  for (const question of [`${reference} give me status timeline`, `ขอไทม์ไลน์ออเดอร์ ${reference}`, `ประวัติสถานะออเดอร์ ${reference} ตั้งแต่ต้นจนถึงปัจจุบัน`, `order ${reference} history`]) {
    assert.deepEqual(parseCommand(question), { type: 'order_timeline', reference });
  }
  for (const question of ['order SO001 SO002 timeline', 'order SO001 timeline companyId 202', 'order SO001 timeline?company=202']) assert.notEqual(parseCommand(question)?.type, 'order_timeline');
  const classify = createClassifier({ openaiApiKey: 'fake', openaiModel: 'synthetic' }, async (_url, options) => {
    const body = JSON.parse(options.body);
    assert(body.tools.some(tool => tool.name === 'get_order_timeline'));
    assert(!body.input.includes(reference)); assert(body.input.includes('[REF_1]'));
    return Response.json({ output: [{ type: 'function_call', name: 'get_order_timeline', arguments: '{}' }] });
  });
  assert.deepEqual(await interpret(`${reference} give me status timeline`, classify, ['order_timeline']), { type: 'order_timeline', reference });
});

test('history is requested only after exact company ownership and unique identity have been verified', async () => {
  for (const rows of [[{ ...owned, companyId: 202 }], [{ ...owned, companyId: undefined }], [owned, { ...owned, orderId: 8 }], [{ ...owned, platformOrderId: reference + '-OTHER' }]]) {
    let calls = 0;
    const client = new ShipXClient(config, async url => { calls++; assert.equal(url.pathname, SEARCH_ENDPOINT); return search(rows); });
    assert.notEqual((await client.orderTimeline(101, reference)).outcome, 'found'); assert.equal(calls, 1);
  }
});

test('history reads all documented pages, keeps actual timestamps and strips employee and reason fields', async () => {
  let pages = 0;
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SEARCH_ENDPOINT) return search();
    assert.equal(url.pathname, '/api/v1/Order/7/status-history');
    assert.equal(url.searchParams.get('sortDirection'), 'asc'); assert.equal(url.searchParams.get('pageSize'), '100');
    assert.equal(url.searchParams.get('pageNumber'), String(++pages));
    return history(pages === 1 ? Array.from({ length: 100 }, (_, i) => event(i + 1, { triggeredBy: 'PRIVATE-EMAIL', reason: 'PRIVATE-REASON' })) : [event(101)]);
  });
  const result = await client.orderTimeline(101, reference);
  assert.equal(pages, 2); assert.equal(result.events.length, 101);
  assert.equal(result.events[100].timestamp, event(101).timestamp);
  assert.equal(result.order.orderNo, reference); assert(!('orderId' in result.order));
  assert.doesNotMatch(JSON.stringify(result), /PRIVATE/);
});

test('malformed, cross-order, repeated and out-of-order histories fail closed', async () => {
  for (const data of [{ orderId: 8, timeline: [event(1)] }, { orderId: 7 },
    { orderId: 7, timeline: [event(1), event(1)] }, { orderId: 7, timeline: [event(2), event(1)] },
    { orderId: 7, timeline: [event(1, { eventId: 9007199254740992 })] }]) {
    const client = new ShipXClient(config, async url => url.pathname === SEARCH_ENDPOINT ? search() : Response.json({ data }));
    await assert.rejects(client.orderTimeline(101, reference), error => /order_history/.test(error.reason));
  }
  const repeated = new ShipXClient(config, async url => url.pathname === SEARCH_ENDPOINT ? search() : history(Array.from({ length: 100 }, (_, i) => event(i + 1))));
  await assert.rejects(repeated.orderTimeline(101, reference), error => error.reason === 'order_history_event_not_verified');
});

test('missing historical times stay explicit and timezone-less ShipX times display in Thai time', async () => {
  const client = new ShipXClient(config, async url => url.pathname === SEARCH_ENDPOINT ? search() : history([
    event(1, { timestamp: undefined, statusCode: 9999 }),
    event(2, { timestamp: '2026-12-01T10:00:00' }),
    event(3, { statusCode: 2002, previousStatusCode: 2002, timestamp: '2026-12-01T10:01:00+07:00' }),
    event(4, { eventType: 'PACKED_STATUS_PRESERVED', previousStatusCode: null, timestamp: '2026-12-01T10:02:00+07:00' }),
  ]));
  const result = await client.orderTimeline(101, reference);
  assert.equal(result.events.length, 2);
  const reply = orderTimelineReply(result, 'ABC');
  assert.match(reply.text, /ShipX ไม่ระบุเวลา/); assert.doesNotMatch(reply.text, /API ไม่ระบุเขตเวลา/);
  assert.equal(result.events[1].timestamp, '2026-12-01T10:00:00+07:00');
  assert.match(reply.text, /01\/12\/2026.*10:00/);
  assert.match(reply.text, /ยังระบุความหมายของสถานะนี้ไม่ได้/);
  assert.equal(timelineTimestamp('2026-02-30T10:00:00Z'), null);
  const empty = orderTimelineReply({ order: result.order, events: [] }, 'ABC');
  assert.match(empty.text, /ยังไม่มีประวัติ/); assert.match(empty.text, /สถานะปัจจุบัน/);
  assert.doesNotMatch(empty.text, /2026|สถานะที่ 1/);
});

test('single-card vertical timelines cover every event newest first and navigation cannot cross groups or revisions', async t => {
  const { store } = setup(t), events = Array.from({ length: 26 }, (_, i) => ({ status: 'กำลังแพ็คสินค้า', timestamp: event(i + 1).timestamp }));
  const shipx = { orderTimeline: async (companyId, ref) => { assert.equal(companyId, 101); assert.equal(ref, reference); return { outcome: 'found', order: { orderNo: reference, status: 'กำลังแพ็คสินค้า' }, events }; } };
  let page = 0, token, total = 0;
  for (;;) {
    const reply = await answerCommand({ store, shipx, groupId, text: `order ${reference} timeline`, actionPage: page });
    assert.equal(reply.message.contents.type, 'bubble');
    const rows = reply.message.contents.body.contents[2].contents;
    assert(rows.length <= 10); total += rows.length;
    assert(Buffer.byteLength(JSON.stringify(reply.message.contents)) < 30000);
    assert.equal(presentationSpec(reply, 'order_timeline'), null);
    for (let i = 0; i < rows.length; i++) {
      const minute = String(26 - page * 10 - i).padStart(2, '0');
      assert.match(rows[i].contents[1].contents[1].text, new RegExp(`07:${minute}`));
    }
    const action = reply.message.contents.footer.contents.flatMap(item => item.contents || []).find(item => item.text === 'ดูประวัติก่อนหน้า ›')?.action;
    if (!action) break;
    token = action.data; const selection = choiceByKey(store.botAction(token, groupId));
    assert.equal(selection.page, ++page); assert.equal(parseCommand(selection.command).reference, reference);
    assert.equal(store.botAction(token, otherGroup), null);
    assert.equal(store.botAction(token, groupId, Date.now() + 86400001), null);
  }
  assert.equal(total, 26);
  store.mapGroup(groupId, { companyId: 101, active: true, orderEnabled: false, name: 'Disabled', revision: store.group(groupId).revision }, 'admin');
  assert.equal(store.botAction(token, groupId), null);
  await answerCommand({ store, groupId, text: `order ${reference} timeline`, shipx: { orderTimeline: () => assert.fail('Denied history query') } });
});

test('one timeline card has connecting lines, one current-status summary and a single highlighted latest event', () => {
  const reply = orderTimelineReply({ order: { orderNo: reference, status: 'กำลังแพ็คสินค้า' }, events: [
    { status: 'สร้างออเดอร์แล้ว', timestamp: '2026-12-02T01:00:00Z' },
    { status: 'กำลังแพ็คสินค้า', timestamp: '2026-12-02T04:00:00Z' },
  ] }, 'ABC Logistics');
  const body = reply.message.contents.body.contents, rows = body[2].contents;
  assert.equal(reply.message.contents.type, 'bubble');
  assert.equal(body[0].contents[0].text, 'ปัจจุบัน · กำลังแพ็คสินค้า');
  assert.equal(rows[0].contents[1].contents[0].contents[0].text, 'กำลังแพ็คสินค้า');
  assert.equal(rows[1].contents[1].contents[0].contents[0].text, 'สร้างออเดอร์แล้ว');
  assert.equal(rows[0].contents[0].contents[0].backgroundColor, '#FFD02E');
  assert.equal(rows[1].contents[0].contents[0].backgroundColor, '#FFFFFF');
  assert.equal(rows[0].contents[0].contents.length, 2); assert.equal(rows[1].contents[0].contents.length, 1);
  assert.equal(reply.message.contents.footer.contents[0].text, 'ABC Logistics');
});

async function issuesReport() {
  const client = new ShipXClient(config, async url => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    return Response.json({ data: { data: Array.from({ length: 15 }, (_, i) => ({ companyId: 101, orderId: i + 1, orderDocumentNo: `FOLLOW-${i + 1}`, status: i === 13 ? 9999 : i === 14 ? 2004 : 2001, orderDate: '2026-12-01', shippingDate: '2026-12-02T08:00:00+07:00', orderType: i % 2, shippingAddress: 'PRIVATE' })), hasMore: false } });
  });
  return client.shippingProgress(101, new Date('2026-12-02T14:30:00+07:00'));
}

test('pending cancellation uses the ShipX label in follow-up links and stays separate from cancelled orders', async () => {
  const now = new Date('2026-12-02T13:00:00+07:00');
  const orders = [3000, 3001, 9999].map((status, index) => ({
    companyId: 101, orderId: index + 1, orderDocumentNo: `FOLLOW-${index + 1}`, status, orderType: 0,
    orderDate: '2026-12-02T10:00:00+07:00', shippingDate: '2026-12-02T18:00:00+07:00',
  }));
  const client = new ShipXClient(config, async url => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    return Response.json({ data: { data: orders, hasMore: false } });
  });
  const followUp = await client.shippingFollowUp(101, now);
  const html = renderShippingReport({ companyName: 'ABC', day: '2026-12-02', time: '13:00', orders: followUp });
  assert.match(html, /FOLLOW-1<\/td><td>รอยืนยันการยกเลิก/);
  assert.match(html, /FOLLOW-3<\/td><td>ยังระบุความหมายของสถานะนี้ไม่ได้/);
  assert.doesNotMatch(html, /FOLLOW-2/);

  const [round] = await client.orderOverview(101, 1, now);
  assert.equal(round.cancelled, 1);
  assert.equal(round.packed, 0);
  assert.equal(round.unknown, 1);
  assert.match(shippingReply(await client.shippingProgress(101, now)).text, /รอยืนยันการยกเลิก.*1/);
});

test('follow-up links include every verified issue beyond the five-row preview and survive AI presentation', async t => {
  const { store } = setup(t), report = await issuesReport();
  const reply = await answerCommand({ store, groupId, text: 'ออเดอร์ที่กำหนดส่งวันนี้ยังแพ็คไม่เสร็จ', shipx: { config, shippingProgress: async () => report },
    present: async (reply, { type }) => ({ reply: generated(reply, type), outcome: 'generated' }) });
  const token = new URL(uri(reply)).hash.slice(1), snapshot = store.shippingReport(token);
  const rows = Object.values(snapshot.orders.items).flat();
  assert.equal(rows.length, 14); assert.equal(report.problems.length, 5);
  assert(rows.some(row => row.orderNo === 'FOLLOW-13')); assert(rows.some(row => row.orderNo === 'FOLLOW-14'));
  assert(!rows.some(row => row.orderNo === 'FOLLOW-15')); assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  assert.equal(snapshot.day, '2026-12-02'); assert.match(renderShippingReport(snapshot), /FOLLOW-13/);
  assert.equal(store.shippingReport(token, Date.now() + 86400001), null);
});

test('issue-report HTTP links expire and revoke, independently of daily shipped notification settings', async t => {
  const { store, map } = setup(t), report = await issuesReport(), now = Date.now();
  map({ alertsEnabled: true, shippingSummaryEnabled: false });
  const issue = (source, at = now) => shippingIssuesLink(store, store.group(groupId), report, '14:30', config.origin, at, source);
  const reply = issue('reply'), notification = issue('notification');
  const packing = shippingIssuesLink(store, store.group(groupId), report, '14:30', config.origin, now, 'reply', 'unpacked');
  const { app, worker } = await createApp({ config, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const open = link => fetch(`http://127.0.0.1:${server.address().port}/shipping-orders`, { method: 'POST', headers: { Authorization: 'Bearer ' + new URL(link).hash.slice(1) } });
  let response = await open(notification); assert.equal(response.status, 200); assert.match(await response.text(), /ออเดอร์ที่ต้องติดตาม/);
  response = await open(packing); assert.equal(response.status, 200); assert.match(await response.text(), /ออเดอร์ที่ยังแพ็คไม่เสร็จ/);
  assert.equal((await open(issue('reply', now - 86400001))).status, 404);
  map({ alertsEnabled: true, shippingSummaryEnabled: false }); assert.equal((await open(notification)).status, 200);
  map({ alertsEnabled: false }); assert.equal((await open(notification)).status, 404); assert.equal((await open(reply)).status, 200); assert.equal((await open(packing)).status, 200);
  map({ reportEnabled: false }); assert.equal((await open(reply)).status, 404); assert.equal((await open(packing)).status, 404);
});

test('packing progress links include unpacked and review orders after AI layout, excluding ready orders', async t => {
  const { store } = setup(t), report = await issuesReport();
  let calls = 0;
  const reply = await answerCommand({ store, groupId, text: 'ความคืบหน้าแพ็ค',
    shipx: { config, shippingProgress: async companyId => { assert.equal(companyId, 101); calls++; return report; } },
    present: async (card, { type }) => ({ reply: generated(card, type), outcome: 'generated' }) });
  const link = reply.message.contents.body.contents.find(component => component.action?.type === 'uri');
  assert.equal(link.contents[0].text, 'ดู 14 ออเดอร์ที่ต้องติดตาม ›');
  assert.equal(link.backgroundColor, '#064ECB');
  assert.equal(calls, 1);
  const token = new URL(link.action.uri).hash.slice(1), snapshot = store.shippingReport(token);
  const rows = Object.values(snapshot.orders.items).flat();
  assert.equal(snapshot.orders.basis, 'shipping_date');
  assert.equal(snapshot.day, report.date);
  assert.equal(snapshot.orders.orderDateFrom, '2026-11-30');
  assert.equal(rows.length, report.toPack + report.unknown);
  assert(rows.some(row => row.orderNo === 'FOLLOW-13'));
  assert.equal(rows.filter(row => row.stage === 'notReady').length, report.toPack);
  assert(rows.some(row => row.orderNo === 'FOLLOW-14' && row.stage === 'unknown'));
  assert(!rows.some(row => row.orderNo === 'FOLLOW-15'));
  assert.doesNotMatch(JSON.stringify(snapshot), /PRIVATE/);
  const html = renderShippingReport(snapshot);
  assert.match(html, /ออเดอร์ที่ต้องติดตาม/);
  assert.match(html, /ช่วงวันที่สั่ง 30\/11\/2026–02\/12\/2026/);
  assert.equal(store.shippingReport(token, Date.now() + 86400001), null);
});

test('packing links are omitted when no unpacked orders exist or the detailed list does not reconcile', async t => {
  const { store } = setup(t), report = await issuesReport(), group = store.group(groupId);
  for (const toPack of [0, report.toPack + 1]) {
    assert.equal(shippingIssuesLink(store, group, { ...report, toPack }, '14:30', config.origin, Date.now(), 'reply', 'unpacked'), undefined);
  }
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
});

test('scheduled issue alerts persist one full snapshot and the same link across retries', async t => {
  const { store, map } = setup(t), report = await issuesReport();
  let now = new Date('2026-12-09T16:00:00+07:00'), calls = 0; const sent = [];
  const time = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(now);
  map({ alertsEnabled: true, alertsTime: time, shippingSummaryEnabled: false });
  const scheduler = createNotifications({ config, store, clock: () => now, shipx: { shippingProgress: async () => { calls++; return report; } },
    present: async (reply, { type }) => ({ reply: generated(reply, type) }),
    line: { push: async (_id, message, key) => { sent.push({ message, key }); if (sent.length === 1) throw new Error('Retry'); } } });
  await scheduler.tick(); now = new Date(now.getTime() + 61000); await scheduler.tick();
  assert.equal(calls, 1); assert.equal(sent.length, 2); assert.deepEqual(sent[0], sent[1]);
  assert.equal(sent[0].message.quickReply, undefined, 'scheduled alerts must not open Quick Reply');
  const link = uri({ message: sent[0].message }); assert(link);
  assert.equal(Object.values(store.shippingReport(new URL(link).hash.slice(1), now.getTime()).orders.items).flat().length, 14);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 1);
});

test('mapping changes during history or issue queries discard results before minting links or actions', async t => {
  const { store, map } = setup(t), report = await issuesReport();
  for (const type of ['timeline', 'issues', 'packing']) {
    const shipx = type === 'timeline' ? { orderTimeline: async () => { map({}); return { outcome: 'found', order: { orderNo: reference, status: 'กำลังแพ็คสินค้า' }, events: Array.from({ length: 15 }, (_, i) => event(i + 1)) }; } } :
      { config, shippingProgress: async () => { map({}); return report; } };
    const reply = await answerCommand({ store, shipx, groupId, text: type === 'timeline' ? `order ${reference} timeline` : type === 'packing' ? 'ความคืบหน้าแพ็ค' : 'ออเดอร์ที่กำหนดส่งวันนี้ยังแพ็คไม่เสร็จ' });
    assert.match(reply.text, /การตั้งค่ากลุ่มเปลี่ยน/);
  }
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM shipping_reports').get().n, 0);
  assert.equal(store.db.prepare('SELECT COUNT(*) n FROM bot_actions').get().n, 0);
});
