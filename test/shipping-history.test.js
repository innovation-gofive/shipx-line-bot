const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { SHIPPING_HISTORY_ENDPOINT, batch, history, detail } = require('./fixtures/shipping-history');
const { renderShippingReport, shippedReportLink } = require('../src/shipping-report');
const { dailyShippedReply } = require('../src/replies');
const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake', origin: 'https://bot.example.test' };
const groupId = 'C' + '1'.repeat(32);
function fixture({ ids = [1], batches, orders = {} } = {}) {
  const calls = [];
  const client = new ShipXClient(config, async url => {
    calls.push(url.pathname);
    assert.notEqual(url.pathname, SHIPPING_ENDPOINT, 'Never scan the whole company order list');
    assert(!url.pathname.endsWith('/status-history'), 'Shipping reports must not use Timeline');
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) {
      assert.deepEqual(Object.fromEntries(url.searchParams), {
        companyId: '101', fromDate: '2026-12-03T00:00:00+07:00', toDate: cutoff.toISOString(),
      });
      return batches ? Response.json({ data: { batches } }) : history(ids);
    }
    assert(url.pathname.endsWith('/detail'));
    const id = Number(url.pathname.split('/').at(-2));
    assert(ids.includes(id), 'An order outside the report was requested');
    return Response.json({ data: detail(id, orders[id]) });
  });
  return { client, calls };
}

test('counts successful full-box shipping scans once per order without any Timeline requests', async () => {
  const reportBatch = batch([1, 2, 2, 3, 4]);
  reportBatch.items[3].isCancelled = true; reportBatch.items[4].newStatus = 2003;
  const f = fixture({ ids: [1,2,3,4], batches: [reportBatch], orders: { 2: { orderType: 1, expressDelivery: true, customerPhone: 'PRIVATE' } } });
  const report = await f.client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 2); assert.equal(report.shopee, 1); assert.equal(report.b2b, 1); assert.equal(report.b2bExpress, 1);
  assert.equal(report.basis, 'platform_history_in_transit'); assert.equal(f.calls.length, 3);
  assert.deepEqual(report.orders.map(row => row.orderNo), ['ORDER-1','ORDER-2']);
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE|shippedAt|timestamp/);
});

test('the report includes only current status 2005 and excludes ready, partially shipped, delivered, cancelled and returned orders', async () => {
  const statuses = [1001,2002,2003,2004,2005,4001,4002,3001,5001,5002];
  const f = fixture({ ids: statuses.map((_, index) => index + 1), orders: Object.fromEntries(statuses.map((status, index) =>
    [index + 1, { status, orderDate: '2026-01-01', shippingDate: '2026-01-02' }])) });
  const report = await f.client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 1); assert.equal(f.calls.length, 11);
  assert.deepEqual(report.orders, [{ orderNo: 'ORDER-5', channel: 'shopee', type: 'B2C', statusCode: 2005, status: 'กำลังขนส่ง' }]);
});

test('unverifiable current status fails explicitly instead of being silently excluded or counted as in-transit', async () => {
  for (const status of [null, undefined, 0, 'unknown']) {
    const f = fixture({ orders: { 1: { status } } });
    await assert.rejects(f.client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_status_not_verified', endpoint: '/api/v2/Order/1/detail' });
  }
  const f = fixture({ orders: { 1: { status: '2005' } } });
  assert.equal((await f.client.dailyShippedOrders(101, cutoff)).orders[0].statusCode, 2005);
  const foreign = fixture({ orders: { 1: { companyId: 202, status: 2004 } } });
  await assert.rejects(foreign.client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_access_not_verified' });
});

test('excluded statuses do not require Express classification and a verified empty in-transit report is explicit', async () => {
  const f = fixture({ ids: [1,2,3], orders: {
    1: { status: 2004, expressDelivery: 'legacy-value' }, 2: { status: 4001 }, 3: { status: 4002 },
  } });
  const report = await f.client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 0); assert.deepEqual(report.orders, []);
  const reply = dailyShippedReply(report, 'ABC', '18:00', config.origin);
  assert.match(reply.text, /ไม่มีออเดอร์กำลังขนส่ง/); assert.match(reply.text, /Total: 0/);
});

test('Bangkok midnight, timezone-less batch times and the exact cutoff are applied before fetching details', async () => {
  const batches = [
    batch([1], { summaryPlatformBatchId: 1, dateCreated: '2026-12-02T17:00:00Z' }),
    batch([2], { summaryPlatformBatchId: 2, dateCreated: '2026-12-03T18:00:00' }),
    batch([3], { summaryPlatformBatchId: 3, dateCreated: '2026-12-03T18:00:00.001+07:00' }),
    batch([4], { summaryPlatformBatchId: 4, dateCreated: '2026-12-02T23:59:59.999+07:00' }),
  ];
  const f = fixture({ ids: [1,2,3,4], batches });
  assert.deepEqual((await f.client.dailyShippedOrders(101, cutoff)).orders.map(row => row.orderNo), ['ORDER-1','ORDER-2']);
  assert.equal(f.calls.length, 3);
});

test('repeated orders across batches are deduplicated and conflicting known platforms fail visibly', async () => {
  const batches = [batch([1]), batch([1], { summaryPlatformBatchId: 2, platform: 'Other' })];
  const f = fixture({ batches }); assert.equal((await f.client.dailyShippedOrders(101, cutoff)).total, 1);
  assert.equal(f.calls.length, 2);
  const conflict = fixture({ batches: [batch([1]), batch([1], { summaryPlatformBatchId: 2, platform: 'Lazada' })] });
  await assert.rejects(conflict.client.dailyShippedOrders(101, cutoff), { reason: 'shipping_channel_conflict' });
});

test('company and exact order ownership remain mandatory without Timeline filtering', async () => {
  for (const order of [{ companyId: 202 }, { orderId: 99 }, { expressDelivery: 'true' }]) {
    const f = fixture({ orders: { 1: order } });
    await assert.rejects(f.client.dailyShippedOrders(101, cutoff), { reason: 'shipping_order_access_not_verified' });
    assert.equal(f.calls.length, 2);
  }
});

test('invalid, foreign, repeated and incomplete report batches cannot silently become a zero or partial total', async () => {
  for (const value of [
    batch([1], { companyId: 202 }), batch([1], { dateCreated: 'invalid' }), batch([-1]),
    batch([1], { items: [{ orderId: 1, previousStatus: 2003, newStatus: 2004, isCancelled: 'false' }] }),
  ]) {
    const f = fixture({ batches: [value] }); await assert.rejects(f.client.dailyShippedOrders(101, cutoff));
  }
  const duplicate = fixture({ batches: [batch([1]), batch([2])] });
  await assert.rejects(duplicate.client.dailyShippedOrders(101, cutoff), { reason: 'shipping_batch_not_verified' });
});

test('missing batch items are fetched with ownership checks, while an empty valid report needs only one API call', async () => {
  let batchDetails = 0;
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history([1], { items: null });
    if (url.pathname === SHIPPING_HISTORY_ENDPOINT + '/1') { batchDetails++; return Response.json({ data: batch([1]) }); }
    assert.equal(url.pathname, '/api/v2/Order/1/detail'); return Response.json({ data: detail(1) });
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1); assert.equal(batchDetails, 1);
  const empty = fixture({ batches: [] }); assert.equal((await empty.client.dailyShippedOrders(101, cutoff)).total, 0); assert.equal(empty.calls.length, 1);
  const malformed = new ShipXClient(config, async () => Response.json({ data: {} }));
  await assert.rejects(malformed.dailyShippedOrders(101, cutoff), { reason: 'shipping_history_not_verified' });
});

test('order detail requests remain bounded to eight concurrent calls and honor cancellation', async () => {
  let active = 0, peak = 0, calls = 0;
  const client = new ShipXClient(config, async url => {
    calls++; if (url.pathname === SHIPPING_HISTORY_ENDPOINT) return history(Array.from({ length: 19 }, (_, i) => i + 1));
    assert(url.pathname.endsWith('/detail')); active++; peak = Math.max(peak, active);
    await new Promise(resolve => setTimeout(resolve, 3)); active--;
    return Response.json({ data: detail(Number(url.pathname.split('/').at(-2))) });
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 19); assert(peak > 1 && peak <= 8); assert.equal(calls, 20);
  const stop = new AbortController(); stop.abort(); await assert.rejects(client.dailyShippedOrders(101, cutoff, stop.signal), { name: 'AbortError' });
  assert.equal(calls, 20);
});

test('cards and detail links use the same report snapshot without in-transit dates or pickup-time columns', async t => {
  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const f = fixture({ ids: [1,2] }), report = await f.client.dailyShippedOrders(101, cutoff);
  const url = shippedReportLink(store, store.group(groupId), report, '18:00', config.origin, cutoff.getTime(), 'reply');
  const saved = store.shippingReport(new URL(url).hash.slice(1), cutoff.getTime());
  assert.equal(saved.orders.items.length, report.total); assert.equal(saved.orders.basis, 'platform_history_in_transit');
  assert(saved.orders.items.every(order => order.statusCode === 2005 && order.status === 'กำลังขนส่ง'));
  const html = renderShippingReport(saved), reply = dailyShippedReply(report, 'ABC Logistics', '18:00', config.origin, url);
  assert.match(html, /ORDER-1/); assert.match(html, /ORDER-2/); assert.match(html, /วันที่รายงานจัดส่ง/);
  assert.match(html, /สถานะเมื่อตรวจข้อมูล/); assert.match(html, /กำลังขนส่ง/); assert.doesNotMatch(html, /ขนส่งเข้ารับ|datetime=/);
  assert.match(reply.text, /เฉพาะสถานะกำลังขนส่ง/); assert.doesNotMatch(reply.text, /Timeline/);
  assert.match(reply.text, /Total: 2/);
});

test('old scan-only report links keep their original snapshot and explicitly ask for a new status-filtered report', () => {
  const html = renderShippingReport({ companyName: 'ABC', day: '2026-12-03', time: '18:00', orders: {
    kind: 'shipped', basis: 'platform_history', items: [{ orderNo: 'OLD-1', type: 'B2C', channel: 'shopee' }],
  } });
  assert.match(html, /รายงานเก่านี้ยังไม่กรองสถานะกำลังขนส่ง/); assert.match(html, /OLD-1/);
});
