const test = require('node:test');
const assert = require('node:assert/strict');
const { ShipXClient, SHIPPING_ENDPOINT, DAILY_ENDPOINT } = require('../src/shipx');
const { Store } = require('../src/store');
const { createApp } = require('../src/app');
const { answerCommand } = require('../src/bot');
const { shippingFollowUpReply, overviewReply } = require('../src/replies');
const { presentationSpec, applyPresentation } = require('../src/ai-response');
const { shippedReportLink } = require('../src/shipping-report');
const groupId = 'C' + '1'.repeat(32);
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'test-key', origin: 'https://bot.example.test', adminPassword: 'long-test-password' };
const now = new Date('2026-11-30T15:00:00+07:00');

test('14:00 customer order cutoff is exclusive in Bangkok and packing, problems and returns never overlap', async () => {
  const fixture = [
    ['2026-11-29T13:59:59.999+07:00', 2002], ['2026-11-29T07:00:00Z', 2002],
    ['2026-11-29T23:59:59.999', 2004],
    ['2026-11-30T13:59:59.999+07:00', 2002], ['2026-11-30T06:59:59.999Z', 2003],
    ['2026-11-30T07:00:00Z', 2004], ['2026-11-30T14:01:00+07:00', 1001],
    ['2026-11-30T09:00:00', 3001], ['2026-11-30T10:00:00+07:00', 3003],
    ['2026-11-30T10:00:00+07:00', 3004], ['2026-11-30T10:00:00+07:00', 2005],
    ['2026-11-30T10:00:00+07:00', 4002], ['2026-11-30T10:00:00+07:00', 5001],
    ['2026-11-30T10:00:00+07:00', 5002], ['2026-11-30T10:00:00+07:00', 9999],
  ];
  const client = new ShipXClient(config, async (url, options) => {
    assert.equal(url.pathname, SHIPPING_ENDPOINT);
    const query = JSON.parse(options.body);
    assert.equal(query.startDate, '2026-11-29T14:00:00+07:00');
    assert.equal(query.endDate, '2026-11-30T13:59:59.999+07:00');
    assert.equal(query.status, undefined);
    return Response.json({ data: { data: fixture.map(([orderDate, status], index) => ({ companyId: 101, orderId: index + 1, orderDate, status })), totalCount: fixture.length } });
  });
  const [day] = await client.orderOverview(101, 1, now);
  assert.equal(day.total, 12);
  assert.deepEqual([day.cancelled, day.packed, day.unpacked, day.problems, day.returns, day.unknown], [1, 4, 2, 2, 2, 1]);
  assert.equal(day.total, day.cancelled + day.packed + day.unpacked + day.problems + day.returns + day.unknown);
  const reply = overviewReply([day]);
  assert.match(reply.text, /มีปัญหา \/ ของหมด: 2/);
  const spec = presentationSpec(reply, 'overview');
  const ai = applyPresentation(reply, 'overview', { title: spec.titles[0], summaryTemplate: spec.templates[0], density: 'compact', sectionOrder: spec.sections.map(s => s.id), rowOrder: spec.sections.flatMap(s => s.rows).reverse() });
  assert.equal(ai.message.contents.header.contents[1].text, reply.view.title);
  assert.equal(ai.message.contents.body.contents[1].contents[0].text, '12 ออเดอร์');
  assert.equal(ai.view.sections[0].rows[0][0], 'ยกเลิก');
});

test('a whole-day aggregate and date-only order timestamps cannot silently replace a verified 14:00 cutoff', async () => {
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return Response.json({ data: { data: [{ companyId: 101, orderId: 1, orderDate: '2026-11-30', status: 2002 }], totalCount: 1 } });
    assert.equal(url.pathname, DAILY_ENDPOINT);
    return Response.json({ data: { appliedCompanyIds: [101], fromDate: '2026-11-30T00:00:00+07:00', toDate: '2026-11-30T23:59:59.999+07:00', totalOrders: 99, statusBreakdown: [{ statusCode: 2002, count: 99 }] } });
  });
  await assert.rejects(client.orderOverview(101, 1, now), error => error.reason.includes('order_cutoff_not_verified'));
});

test('verified zero pending orders produce only the completion message, date and round', () => {
  const reply = shippingFollowUpReply({ b2c: [], b2b: [], unknown: [] }, '2026-11-30', '15:00');
  assert.match(reply.text, /ออเดอร์วันนี้จัดส่งทั้งหมดแล้ว/);
  assert.doesNotMatch(reply.text, /B2C|B2B|0 ออเดอร์|ยังไม่ได้จัดส่ง|รอรถ/);
  assert.equal(reply.view.sections.length, 0);
  assert.equal(reply.view.metric, undefined);
});

test('query shipping links open without enabling daily notifications, escape order names and revoke on remapping', async t => {
  const store = new Store(':memory:'); store.seedDemo();
  t.after(() => store.close());
  const { app, worker } = await createApp({ config: { ...config, shippingDateIsDueDate: false }, store, shipx: {}, line: {} });
  const server = app.listen(0, '127.0.0.1'); await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { await worker.stop(); await new Promise(resolve => server.close(resolve)); });
  const group = store.group(groupId), timestamp = Date.now();
  const report = { date: '2026-11-30', total: 1, orders: [{ orderNo: 'SO-1<script>', channel: 'shopee', type: 'B2C' }] };
  const issue = (source = 'reply', at = timestamp) => shippedReportLink(store, group, report, '15:00', config.origin, at, source);
  const open = link => fetch(`http://127.0.0.1:${server.address().port}/shipping-orders`, { method: 'POST', headers: { Authorization: 'Bearer ' + new URL(link).hash.slice(1) } });
  const link = issue();
  const response = await open(link); assert.equal(response.status, 200);
  const html = await response.text();
  assert.match(html, /ออเดอร์ที่จัดส่งแล้ว/); assert.match(html, /SO-1&lt;script&gt;/); assert.doesNotMatch(html, /<script>/);
  assert.equal((await open(issue('notification'))).status, 404);
  assert.equal((await open(issue('reply', timestamp - 86400001))).status, 404);
  assert.equal(shippedReportLink(store, group, { ...report, total: 2 }, '15:00', config.origin), undefined);
  store.mapGroup(groupId, { companyId: 202, active: true, orderEnabled: true, reportEnabled: true, name: 'Remapped', revision: group.revision }, 'admin');
  assert.equal((await open(link)).status, 404);
});

test('query shipping cards link to the exact verified snapshot and use small text follow-up actions', async t => {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const report = { date: '2026-11-30', shopee: 1, lazada: 0, tiktok: 0, express: 0, b2b: 0, total: 1, orders: [{ orderNo: 'SENT-123', channel: 'shopee', type: 'B2C' }] };
  const reply = await answerCommand({ store, groupId, text: 'รายงานการจัดส่งวันนี้', shipx: { config, dailyShippedOrders: async () => report } });
  const action = reply.message.contents.body.contents.find(component => component.action?.type === 'uri');
  assert.equal(action.type, 'text'); assert.equal(action.size, 'xs');
  const saved = store.shippingReport(new URL(action.action.uri).hash.slice(1));
  assert.deepEqual(saved.orders.items, report.orders);
  assert.doesNotMatch(JSON.stringify(reply.message), /SENT-123/);
  const followUps = reply.message.contents.footer.contents[0].contents;
  assert(followUps.every(component => component.type === 'text'));
  assert.deepEqual(followUps.map(component => store.botAction(component.action.data, groupId)).sort(), ['orders', 'packing']);
});
