const test = require('node:test');
const assert = require('node:assert/strict');
const { Store } = require('../src/store');
const { ShipXClient, SHIPPING_ENDPOINT } = require('../src/shipx');
const { catalog, detail, event, timeline } = require('./fixtures/shipping-history');
const { renderShippingReport, shippedReportLink } = require('../src/shipping-report');
const { dailyShippedReply } = require('../src/replies');

const cutoff = new Date('2026-12-03T18:00:00+07:00');
const config = { shipxBaseUrl: 'https://api.example.test', shipxApiKey: 'fake', origin: 'https://bot.example.test' };
const groupId = 'C' + '1'.repeat(32);

test('reports count direct transit transitions once in the Thai window even after the order is delivered', async t => {
  const rows = [
    detail(1, { status: 4002, shippingDate: '2026-12-04', orderDate: '2026-11-28' }),
    detail(2, { status: 2005 }),
    detail(3, { status: 2005 }),
    detail(4, { status: 2005 }),
    detail(5, { status: 2005, shippingPlatform: 'TikTok Shop' }),
  ];
  const histories = {
    1: [event(1, { timestamp: '2026-12-03T17:30:00', previousStatusCode: 2001 }),
      event(2, { timestamp: '2026-12-02T17:00:00Z', previousStatusCode: 2003 }),
      event(3, { timestamp: '2026-12-04T10:00:00+07:00', previousStatusCode: 2003 })],
    2: [event(1, { timestamp: '2026-12-02T16:59:59.999Z' })],
    3: [event(1, { timestamp: '2026-12-03T18:00:00.001+07:00' })],
    4: [event(1, { previousStatusCode: 2005 }), event(2, { eventType: 'ORDER_CREATED', previousStatusCode: null }),
      event(3, { eventType: 'PACKED_STATUS_PRESERVED' })],
    5: [event(1, { timestamp: cutoff.toISOString(), previousStatusCode: null })],
  };

  const client = new ShipXClient(config, async (url, req) => {
    if (url.pathname === SHIPPING_ENDPOINT) {
      assert.deepEqual(JSON.parse(req.body), { companyIds: [101], pageNumber: 1, pageSize: 50, sortBy: 'orderId', sortOrder: 'asc' });
      return catalog(rows);
    }
    assert.match(url.pathname, /\/status-history$/);
    assert.equal(url.searchParams.get('startDate'), '2026-12-03T00:00:00+07:00');
    assert.equal(url.searchParams.get('endDate'), cutoff.toISOString());
    const id = Number(url.pathname.split('/').at(-2));
    return timeline(id, histories[id]);
  });
  const report = await client.dailyShippedOrders(101, cutoff);
  assert.equal(report.total, 2);
  assert.deepEqual(report.orders.map(order => [order.orderNo, order.shippedAt]), [
    ['ORDER-1', '2026-12-03T17:30:00+07:00'], ['ORDER-5', cutoff.toISOString()],
  ]);
  assert.equal(report.shopee, 1);
  assert.equal(report.tiktok, 1);

  const store = new Store(':memory:'); store.seedDemo(); t.after(() => store.close());
  const link = shippedReportLink(store, store.group(groupId), report, '18:00', config.origin, cutoff.getTime(), 'reply');
  const saved = store.shippingReport(new URL(link).hash.slice(1), cutoff.getTime());
  assert.deepEqual(saved.orders.items, report.orders);
  const html = renderShippingReport(saved), reply = dailyShippedReply(report, 'ABC', '18:00', config.origin, link);
  assert.match(html, /วันที่เปลี่ยนเป็นกำลังขนส่ง/);
  assert.match(html, /<time datetime="2026-12-03T17:30:00\+07:00"/);
  assert.doesNotMatch(html, /ORDER-[234]\b/);
  assert.match(reply.text, /Total: 2/);
  assert.match(reply.text, /นับออเดอร์ที่เปลี่ยนเป็นกำลังขนส่ง/);
});

test('a scoped history yields a verified zero even when current order status is 2005', async () => {
  for (const entries of [[], null]) {
    const client = new ShipXClient(config, async url => url.pathname === SHIPPING_ENDPOINT ?
      catalog([detail(1)]) : timeline(1, entries));
    const report = await client.dailyShippedOrders(101, cutoff);
    assert.equal(report.total, 0);
    assert.deepEqual(report.orders, []);
  }
});

test('status events on a later page are counted even if returned out of timestamp order', async () => {
  const pages = [];
  const client = new ShipXClient(config, async url => {
    if (url.pathname === SHIPPING_ENDPOINT) return catalog([detail(1)]);
    const index = Number(url.searchParams.get('pageNumber'));
    pages.push(index);
    return timeline(1, index === 1 ?
      Array.from({ length: 100 }, (_, i) => event(i + 1, { statusCode: 2002 })) :
      [event(101, { timestamp: '2026-12-03T09:00:00', previousStatusCode: 2002 })]);
  });
  assert.equal((await client.dailyShippedOrders(101, cutoff)).total, 1);
  assert.deepEqual(pages, [1, 2]);
});

test('old scan-based reports keep their original list and explain their counting basis', () => {
  for (const basis of ['platform_history', 'platform_history_in_transit']) {
    const html = renderShippingReport({
      companyName: 'ABC', day: '2026-12-03', time: '18:00',
      orders: { kind: 'shipped', basis, items: [{ orderNo: 'OLD-1', type: 'B2C', channel: 'shopee', statusCode: 2005 }] },
    });
    assert.match(html, /OLD-1/);
    assert.match(html, /รายงานสแกน|รายงานจัดส่งของ ShipX/);
    assert.doesNotMatch(html, /<time datetime=/);
  }
});
